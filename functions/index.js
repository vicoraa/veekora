'use strict';

/**
 * VEEKORA — Firebase Cloud Functions backend
 * Runtime: Node.js 20, CommonJS
 *
 * Implements:
 *  - createR2UploadUrl: authenticated, short-lived Cloudflare R2 upload URL
 *  - finalizeR2Upload: verifies the object in R2 and records owned media
 *  - requestR2MediaDeletion: records a deletion request without unsafe deletion
 *  - verifyRecaptcha: server-side Google reCAPTCHA v2 verification
 *  - cleanupExpiredR2Media: safely cleans abandoned uploads and eligible media
 *
 * Required secrets:
 *  R2_ACCOUNT_ID
 *  R2_ACCESS_KEY_ID
 *  R2_SECRET_ACCESS_KEY
 *  R2_BUCKET_NAME
 *  RECAPTCHA_SECRET_KEY
 *
 * Optional parameter:
 *  R2_PUBLIC_BASE_URL (leave blank when the bucket is private)
 *
 * The publishing workflow must set these fields before scheduled deletion:
 *  status: 'ready'
 *  allDestinationsPublished: true
 *  hasPendingRetries: false
 *  activeReferenceCount: 0
 *  retentionDeleteAt: Firestore Timestamp, at least 72 hours after the
 *                     last successful destination publish.
 *
 * Client-side writes to the media collection must be denied by Firestore rules.
 */

const crypto = require('node:crypto');
const admin = require('firebase-admin');

const {
  onCall,
  onRequest,
  HttpsError
} = require('firebase-functions/v2/https');

const { onSchedule } = require('firebase-functions/v2/scheduler');

const {
  defineSecret,
  defineString
} = require('firebase-functions/params');

const logger = require('firebase-functions/logger');

const {
  S3Client,
  PutObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand
} = require('@aws-sdk/client-s3');

const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');


if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

const REGION = 'us-central1';

const MAX_UPLOAD_BYTES = 250 * 1024 * 1024;
const UPLOAD_URL_TTL_SECONDS = 10 * 60;
const UPLOAD_RECORD_TTL_HOURS = 2;
const CLEANUP_BATCH_SIZE = 100;


const R2_ACCOUNT_ID = defineSecret('R2_ACCOUNT_ID');
const R2_ACCESS_KEY_ID = defineSecret('R2_ACCESS_KEY_ID');
const R2_SECRET_ACCESS_KEY = defineSecret('R2_SECRET_ACCESS_KEY');
const R2_BUCKET_NAME = defineSecret('R2_BUCKET_NAME');

const RECAPTCHA_SECRET_KEY = defineSecret('RECAPTCHA_SECRET_KEY');

const R2_PUBLIC_BASE_URL = defineString(
  'R2_PUBLIC_BASE_URL',
  { default: '' }
);


const R2_SECRETS = [
  R2_ACCOUNT_ID,
  R2_ACCESS_KEY_ID,
  R2_SECRET_ACCESS_KEY,
  R2_BUCKET_NAME
];


const ALLOWED_MEDIA_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/quicktime',
  'video/webm'
]);


function requireAuth(request) {
  if (!request.auth || !request.auth.uid) {
    throw new HttpsError(
      'unauthenticated',
      'Please sign in to use VEEKORA media storage.'
    );
  }

  return request.auth.uid;
}


function getString(value, field, maxLength) {
  if (typeof value !== 'string') {
    throw new HttpsError(
      'invalid-argument',
      `${field} is required.`
    );
  }

  const clean = value.trim();

  if (!clean || clean.length > maxLength) {
    throw new HttpsError(
      'invalid-argument',
      `${field} is invalid.`
    );
  }

  return clean;
}


function getPositiveSafeInteger(value, field) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new HttpsError(
      'invalid-argument',
      `${field} must be a positive whole number.`
    );
  }

  return value;
}


function normalizeFileName(value) {
  const name = getString(value, 'fileName', 180);

  const normalized = name
    .replace(/[\\/]/g, '_')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\.\./g, '.')
    .trim();

  if (
    !normalized ||
    normalized === '.' ||
    normalized === '..'
  ) {
    throw new HttpsError(
      'invalid-argument',
      'The filename is invalid.'
    );
  }

  return normalized;
}


function getR2Client() {
  const accountId = R2_ACCOUNT_ID.value().trim();
  const accessKeyId = R2_ACCESS_KEY_ID.value().trim();
  const secretAccessKey = R2_SECRET_ACCESS_KEY.value().trim();
  const bucketName = R2_BUCKET_NAME.value().trim();

  if (
    !accountId ||
    !accessKeyId ||
    !secretAccessKey ||
    !bucketName
  ) {
    throw new HttpsError(
      'failed-precondition',
      'Cloudflare R2 is not configured. Complete the VEEKORA server setup first.'
    );
  }

  const client = new S3Client({
    region: 'auto',
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    forcePathStyle: true,
    credentials: {
      accessKeyId,
      secretAccessKey
    }
  });

  return {
    client,
    bucketName
  };
}


function buildDeliveryUrl(objectKey) {
  const base = R2_PUBLIC_BASE_URL.value().trim();

  if (!base) {
    return null;
  }

  let parsed;

  try {
    parsed = new URL(base);
  } catch (_) {
    logger.error('R2_PUBLIC_BASE_URL is not a valid URL.');
    return null;
  }

  if (parsed.protocol !== 'https:') {
    logger.error('R2_PUBLIC_BASE_URL must use HTTPS.');
    return null;
  }

  return `${parsed.href.replace(/\/+$/, '')}/${objectKey
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;
}


function callableError(error, safeMessage) {
  if (error instanceof HttpsError) {
    return error;
  }

  logger.error(safeMessage, error);

  return new HttpsError(
    'internal',
    safeMessage
  );
}


/* =========================================================
   1. CREATE R2 UPLOAD URL
   ========================================================= */

exports.createR2UploadUrl = onCall(
  {
    region: REGION,
    secrets: R2_SECRETS,
    timeoutSeconds: 30,
    memory: '256MiB'
  },

  async (request) => {
    const uid = requireAuth(request);

    try {
      const fileName = normalizeFileName(
        request.data && request.data.fileName
      );

      const contentType = getString(
        request.data && request.data.contentType,
        'contentType',
        100
      ).toLowerCase();

      const size = getPositiveSafeInteger(
        request.data && request.data.size,
        'size'
      );

      if (!ALLOWED_MEDIA_TYPES.has(contentType)) {
        throw new HttpsError(
          'invalid-argument',
          'This image or video format is not supported.'
        );
      }

      if (size > MAX_UPLOAD_BYTES) {
        throw new HttpsError(
          'resource-exhausted',
          'The selected file exceeds the current 250 MB upload limit.'
        );
      }

      const { client, bucketName } = getR2Client();

      const uploadId = crypto.randomUUID();

      const objectKey =
        `users/${uid}/media/${uploadId}`;

      const now = admin.firestore.Timestamp.now();

      const expiresAt = admin.firestore.Timestamp.fromMillis(
        now.toMillis() +
        UPLOAD_RECORD_TTL_HOURS * 60 * 60 * 1000
      );

      const uploadRef = db
        .collection('r2UploadRequests')
        .doc(uploadId);

      await uploadRef.create({
        uploadId,
        mediaId: uploadId,
        ownerUid: uid,
        fileName,
        contentType,
        expectedSize: size,
        objectKey,
        status: 'pending',
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        expiresAt
      });

      const command = new PutObjectCommand({
        Bucket: bucketName,
        Key: objectKey,
        ContentType: contentType
      });

      const uploadUrl = await getSignedUrl(
        client,
        command,
        {
          expiresIn: UPLOAD_URL_TTL_SECONDS
        }
      );

      return {
        uploadUrl,
        uploadId,
        objectKey,
        headers: {
          'Content-Type': contentType
        }
      };

    } catch (error) {
      throw callableError(
        error,
        'VEEKORA could not prepare the media upload. Please try again.'
      );
    }
  }
);


/* =========================================================
   2. VERIFY AND FINALIZE R2 UPLOAD
   ========================================================= */

exports.finalizeR2Upload = onCall(
  {
    region: REGION,
    secrets: R2_SECRETS,
    timeoutSeconds: 60,
    memory: '512MiB'
  },

  async (request) => {
    const uid = requireAuth(request);

    try {
      const data = request.data || {};

      const uploadId = getString(
        data.uploadId,
        'uploadId',
        80
      );

      const suppliedObjectKey = getString(
        data.objectKey,
        'objectKey',
        500
      );

      const suppliedFileName = normalizeFileName(
        data.fileName
      );

      const suppliedContentType = getString(
        data.contentType,
        'contentType',
        100
      ).toLowerCase();

      const suppliedSize = getPositiveSafeInteger(
        data.size,
        'size'
      );

      if (!/^[0-9a-f-]{36}$/i.test(uploadId)) {
        throw new HttpsError(
          'invalid-argument',
          'The upload reference is invalid.'
        );
      }

      const uploadRef = db
        .collection('r2UploadRequests')
        .doc(uploadId);

      const uploadSnapshot = await uploadRef.get();

      if (!uploadSnapshot.exists) {
        throw new HttpsError(
          'not-found',
          'The upload request could not be found. Please start the upload again.'
        );
      }

      const upload = uploadSnapshot.data();

      if (upload.ownerUid !== uid) {
        throw new HttpsError(
          'permission-denied',
          'You cannot finalize another user’s upload.'
        );
      }

      if (
        upload.objectKey !== suppliedObjectKey ||
        upload.mediaId !== uploadId
      ) {
        throw new HttpsError(
          'permission-denied',
          'The upload reference does not match this account.'
        );
      }

      if (
        upload.fileName !== suppliedFileName ||
        upload.contentType !== suppliedContentType ||
        upload.expectedSize !== suppliedSize
      ) {
        throw new HttpsError(
          'invalid-argument',
          'The uploaded file details do not match the original request.'
        );
      }

      const mediaRef = db
        .collection('media')
        .doc(uploadId);

      // Make finalization safe to repeat after a network interruption.
      if (upload.status === 'finalized') {
        const existingMedia = await mediaRef.get();

        if (
          existingMedia.exists &&
          existingMedia.data().ownerUid === uid
        ) {
          const media = existingMedia.data();

          return {
            mediaId: uploadId,
            objectKey: media.objectKey,
            deliveryUrl: media.deliveryUrl || null,
            thumbnailUrl: media.thumbnailUrl || null
          };
        }

        throw new HttpsError(
          'failed-precondition',
          'The media record needs support review.'
        );
      }

      if (upload.status !== 'pending') {
        throw new HttpsError(
          'failed-precondition',
          'This upload is no longer available. Please upload the file again.'
        );
      }

      if (
        upload.expiresAt &&
        upload.expiresAt.toMillis() < Date.now()
      ) {
        throw new HttpsError(
          'deadline-exceeded',
          'This upload expired. Please upload the file again.'
        );
      }

      const { client, bucketName } = getR2Client();

      let head;

      try {
        head = await client.send(
          new HeadObjectCommand({
            Bucket: bucketName,
            Key: upload.objectKey
          })
        );

      } catch (error) {
        logger.warn(
          'R2 object verification failed.',
          {
            uploadId,
            uid,
            error: String(
              error && error.name || 'R2 error'
            )
          }
        );

        throw new HttpsError(
          'failed-precondition',
          'The uploaded file could not be verified in storage. Please retry the upload.'
        );
      }

      if (
        !Number.isSafeInteger(head.ContentLength) ||
        head.ContentLength !== upload.expectedSize ||
        String(head.ContentType || '').toLowerCase() !== upload.contentType
      ) {
        throw new HttpsError(
          'failed-precondition',
          'The stored file does not match the requested file details.'
        );
      }

      const deliveryUrl = buildDeliveryUrl(
        upload.objectKey
      );

      const now = admin.firestore.FieldValue.serverTimestamp();

      await db.runTransaction(async (transaction) => {
        const freshUpload = await transaction.get(uploadRef);

        if (!freshUpload.exists) {
          throw new HttpsError(
            'not-found',
            'The upload request no longer exists.'
          );
        }

        const fresh = freshUpload.data();

        if (
          fresh.ownerUid !== uid ||
          fresh.objectKey !== upload.objectKey
        ) {
          throw new HttpsError(
            'permission-denied',
            'The upload ownership check failed.'
          );
        }

        if (fresh.status === 'finalized') {
          return;
        }

        if (fresh.status !== 'pending') {
          throw new HttpsError(
            'failed-precondition',
            'This upload has already been closed.'
          );
        }

        transaction.create(mediaRef, {
          mediaId: uploadId,
          ownerUid: uid,
          fileName: upload.fileName,
          contentType: upload.contentType,
          size: upload.expectedSize,
          objectKey: upload.objectKey,
          deliveryUrl,
          thumbnailUrl: null,
          status: 'ready',
          objectAvailable: true,
          deletionRequested: false,
          activeReferenceCount: 0,
          allDestinationsPublished: false,
          hasPendingRetries: false,
          createdAt: now,
          updatedAt: now
        });

        transaction.update(uploadRef, {
          status: 'finalized',
          finalizedAt: now
        });
      });

      return {
        mediaId: uploadId,
        objectKey: upload.objectKey,
        deliveryUrl,
        thumbnailUrl: null
      };

    } catch (error) {
      throw callableError(
        error,
        'VEEKORA could not confirm the uploaded media. Please try again or contact support.'
      );
    }
  }
);


/* =========================================================
   3. RECORD MEDIA DELETION REQUEST
   ========================================================= */

exports.requestR2MediaDeletion = onCall(
  {
    region: REGION,
    timeoutSeconds: 30,
    memory: '256MiB'
  },

  async (request) => {
    const uid = requireAuth(request);

    const mediaId = getString(
      request.data && request.data.mediaId,
      'mediaId',
      100
    );

    const mediaRef = db
      .collection('media')
      .doc(mediaId);

    try {
      const snapshot = await mediaRef.get();

      if (!snapshot.exists) {
        throw new HttpsError(
          'not-found',
          'The media item could not be found.'
        );
      }

      const media = snapshot.data();

      if (media.ownerUid !== uid) {
        throw new HttpsError(
          'permission-denied',
          'You cannot manage another user’s media.'
        );
      }

      if (
        media.objectAvailable === false ||
        media.status === 'deleted'
      ) {
        return {
          requested: false,
          alreadyDeleted: true
        };
      }

      await mediaRef.set(
        {
          deletionRequested: true,
          deletionRequestedAt:
            admin.firestore.FieldValue.serverTimestamp(),
          updatedAt:
            admin.firestore.FieldValue.serverTimestamp()
        },
        { merge: true }
      );

      return {
        requested: true,
        deleted: false,
        message:
          'Your request has been recorded. Media is kept until VEEKORA confirms that no active post or retry still needs it and the retention policy allows deletion.'
      };

    } catch (error) {
      throw callableError(
        error,
        'VEEKORA could not record the media deletion request. Please try again.'
      );
    }
  }
);


/* =========================================================
   4. GOOGLE reCAPTCHA SERVER VERIFICATION
   ========================================================= */

// Only the known VEEKORA website origins may call this endpoint.
// Add another origin here only if you deliberately use another website domain.
const RECAPTCHA_ALLOWED_ORIGINS = new Set([
  'https://app.veekora.com',
  'https://veekora.com',
  'https://www.veekora.com',
  'http://localhost:5000',
  'http://127.0.0.1:5000'
]);


exports.verifyRecaptcha = onRequest(
  {
    region: REGION,
    secrets: [RECAPTCHA_SECRET_KEY],
    timeoutSeconds: 20,
    memory: '256MiB'
  },

  async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');

    const origin = String(
      req.get('origin') || ''
    ).replace(/\/$/, '');

    if (
      !origin ||
      !RECAPTCHA_ALLOWED_ORIGINS.has(origin)
    ) {
      return res.status(403).json({
        success: false,
        error: 'origin_not_allowed'
      });
    }

    // CORS is restricted to the approved VEEKORA origins above.
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
      return res.status(204).send('');
    }

    if (req.method !== 'POST') {
      res.set('Allow', 'POST, OPTIONS');

      return res.status(405).json({
        success: false,
        error: 'method_not_allowed'
      });
    }

    const token =
      req.body &&
      typeof req.body.token === 'string'
        ? req.body.token.trim()
        : '';

    if (!token || token.length > 4096) {
      return res.status(400).json({
        success: false,
        error: 'invalid_token'
      });
    }

    const secret = RECAPTCHA_SECRET_KEY.value().trim();

    if (!secret) {
      logger.error(
        'RECAPTCHA_SECRET_KEY is not configured.'
      );

      return res.status(503).json({
        success: false,
        error: 'verification_unavailable'
      });
    }

    try {
      const form = new URLSearchParams({
        secret,
        response: token
      });

      const verificationResponse = await fetch(
        'https://www.google.com/recaptcha/api/siteverify',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: form,
          signal: AbortSignal.timeout(10000)
        }
      );

      if (!verificationResponse.ok) {
        logger.error(
          'Google reCAPTCHA verification service returned a non-success response.',
          {
            status: verificationResponse.status
          }
        );

        return res.status(503).json({
          success: false,
          error: 'verification_unavailable'
        });
      }

      const result = await verificationResponse.json();

      // Compare Google's verified hostname with the website origin,
      // not with the Cloud Functions hostname.
      const expectedHost = new URL(origin)
        .hostname
        .toLowerCase()
        .replace(/\.$/, '');

      const returnedHost = String(
        result.hostname || ''
      ).toLowerCase().replace(/\.$/, '');

      const hostMatches = Boolean(
        expectedHost &&
        returnedHost &&
        expectedHost === returnedHost
      );

      if (
        result.success === true &&
        hostMatches
      ) {
        return res.status(200).json({
          success: true
        });
      }

      logger.warn(
        'Google reCAPTCHA token was rejected.',
        {
          success: result.success === true,
          hostnameMatched: hostMatches,
          errorCodes: Array.isArray(result['error-codes'])
            ? result['error-codes']
            : []
        }
      );

      return res.status(200).json({
        success: false
      });

    } catch (error) {
      logger.error(
        'Google reCAPTCHA verification request failed.',
        error
      );

      return res.status(503).json({
        success: false,
        error: 'verification_unavailable'
      });
    }
  }
);


/* =========================================================
   5. SCHEDULED SAFE R2 CLEANUP
   ========================================================= */

exports.cleanupExpiredR2Media = onSchedule(
  {
    schedule: 'every 60 minutes',
    timeZone: 'Etc/UTC',
    region: REGION,
    secrets: R2_SECRETS,
    timeoutSeconds: 540,
    memory: '512MiB',
    maxInstances: 1
  },

  async () => {
    const { client, bucketName } = getR2Client();

    const now = admin.firestore.Timestamp.now();

    let abandonedRemoved = 0;
    let mediaRemoved = 0;


    // Clean abandoned uploads that were never finalized.
    const pendingUploads = await db
      .collection('r2UploadRequests')
      .where('status', '==', 'pending')
      .limit(CLEANUP_BATCH_SIZE)
      .get();


    for (const doc of pendingUploads.docs) {
      const upload = doc.data();

      if (
        !upload.expiresAt ||
        upload.expiresAt.toMillis() > now.toMillis()
      ) {
        continue;
      }

      if (!upload.objectKey || !upload.ownerUid) {
        continue;
      }

      try {
        await client.send(
          new DeleteObjectCommand({
            Bucket: bucketName,
            Key: upload.objectKey
          })
        );

        await doc.ref.set(
          {
            status: 'expired',
            cleanedAt:
              admin.firestore.FieldValue.serverTimestamp()
          },
          { merge: true }
        );

        abandonedRemoved += 1;

      } catch (error) {
        logger.error(
          'Could not clean an expired R2 upload.',
          {
            uploadId: doc.id,
            error
          }
        );
      }
    }


    // Find media whose retention timestamp has passed.
    const expiredMedia = await db
      .collection('media')
      .where('retentionDeleteAt', '<=', now)
      .limit(CLEANUP_BATCH_SIZE)
      .get();


    for (const doc of expiredMedia.docs) {
      const media = doc.data();

      // Fail closed: every condition must be explicitly satisfied.
      const eligible =
        media.status === 'ready' &&
        media.objectAvailable === true &&
        media.allDestinationsPublished === true &&
        media.hasPendingRetries === false &&
        media.activeReferenceCount === 0 &&
        media.retentionDeleteAt &&
        typeof media.objectKey === 'string' &&
        typeof media.ownerUid === 'string';

      if (!eligible) {
        continue;
      }

      try {
        await client.send(
          new DeleteObjectCommand({
            Bucket: bucketName,
            Key: media.objectKey
          })
        );

        // Keep the Firestore media record for post history.
        // Only the actual R2 object is deleted.
        await doc.ref.set(
          {
            status: 'deleted',
            objectAvailable: false,
            objectDeletedAt:
              admin.firestore.FieldValue.serverTimestamp(),
            deletionRequested: false,
            updatedAt:
              admin.firestore.FieldValue.serverTimestamp()
          },
          { merge: true }
        );

        mediaRemoved += 1;

      } catch (error) {
        logger.error(
          'Could not delete an expired media object.',
          {
            mediaId: doc.id,
            error
          }
        );
      }
    }


    logger.info(
      'VEEKORA R2 cleanup finished.',
      {
        abandonedRemoved,
        mediaRemoved
      }
    );
  }
);
