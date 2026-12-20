/*
 * VEEKORA — Cloudflare R2 media client
 *
 * SECURITY RULES:
 * - Never place R2 access keys, secret keys, or bucket credentials here.
 * - The browser obtains short-lived upload URLs from authenticated Firebase
 *   Cloud Functions and uploads bytes directly to Cloudflare R2.
 * - Cloud Functions must independently validate authentication, ownership,
 *   MIME type, file size, object key, upload completion and media references.
 * - The browser must never delete R2 objects directly.
 *
 * REQUIRED FIREBASE CALLABLE CONTRACT:
 *
 * createR2UploadUrl({ fileName, contentType, size })
 *   -> {
 *        uploadUrl: string,
 *        uploadId: string,
 *        objectKey: string,
 *        headers?: Record<string, string>
 *      }
 *
 * finalizeR2Upload({
 *   uploadId, objectKey, fileName, contentType, size
 * })
 *   -> {
 *        mediaId: string,
 *        objectKey: string,
 *        deliveryUrl?: string,
 *        thumbnailUrl?: string
 *      }
 *
 * requestR2MediaDeletion({ mediaId })
 *   -> backend-controlled deletion/scheduling result
 *
 * The callable functions must require Firebase Authentication.
 */

import { app, auth } from "./firebase.js";
import {
  getFunctions,
  httpsCallable
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-functions.js";

// This must match the region where the VEEKORA callable functions are deployed.
const FUNCTIONS_REGION = "us-central1";

const functions = getFunctions(app, FUNCTIONS_REGION);

const createUploadUrlCall = httpsCallable(
  functions,
  "createR2UploadUrl"
);

const finalizeUploadCall = httpsCallable(
  functions,
  "finalizeR2Upload"
);

const requestDeletionCall = httpsCallable(
  functions,
  "requestR2MediaDeletion"
);

const ALLOWED_MEDIA_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "video/mp4",
  "video/quicktime",
  "video/webm"
]);

function requireSignedInUser() {
  if (!auth.currentUser) {
    throw new Error("Please sign in before uploading or managing media.");
  }
}

function validateMediaFile(file) {
  if (!(file instanceof File)) {
    throw new TypeError("Select a valid image or video file.");
  }

  if (!Number.isSafeInteger(file.size) || file.size < 1) {
    throw new Error("The selected file is empty or has an invalid size.");
  }

  if (!ALLOWED_MEDIA_TYPES.has(file.type)) {
    throw new Error(
      "Unsupported file type. Use JPEG, PNG, WebP, GIF, MP4, MOV or WebM."
    );
  }

  if (typeof file.name !== "string" || !file.name.trim()) {
    throw new Error("The selected file must have a valid filename.");
  }
}

function validateUploadUrl(value) {
  if (typeof value !== "string" || !value) {
    throw new Error("The media service did not provide an upload URL.");
  }

  let parsed;

  try {
    parsed = new URL(value);
  } catch (_) {
    throw new Error("The media service returned an invalid upload URL.");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("The media service returned an insecure upload URL.");
  }

  return parsed.href;
}

function validateUploadInfo(data) {
  if (
    !data ||
    typeof data.uploadId !== "string" ||
    !data.uploadId.trim() ||
    typeof data.objectKey !== "string" ||
    !data.objectKey.trim()
  ) {
    throw new Error(
      "The media upload service returned an incomplete upload response."
    );
  }

  return {
    uploadUrl: validateUploadUrl(data.uploadUrl),
    uploadId: data.uploadId,
    objectKey: data.objectKey,
    headers:
      data.headers && typeof data.headers === "object" && !Array.isArray(data.headers)
        ? data.headers
        : {}
  };
}

function buildUploadHeaders(signedHeaders, contentType) {
  const headers = new Headers();

  for (const [name, value] of Object.entries(signedHeaders)) {
    if (typeof value !== "string") continue;
    headers.set(name, value);
  }

  if (headers.has("Content-Type")) {
    if (headers.get("Content-Type") !== contentType) {
      throw new Error(
        "The upload service returned a content-type mismatch. Please try again."
      );
    }
  } else {
    headers.set("Content-Type", contentType);
  }

  return headers;
}

function getCallableData(result) {
  return result && result.data && typeof result.data === "object"
    ? result.data
    : {};
}

/**
 * Upload an image or video directly to R2 using a short-lived backend URL.
 *
 * @param {File} file Selected browser File.
 * @param {{ signal?: AbortSignal }} options Optional cancellation signal.
 */
export async function uploadMedia(file, options = {}) {
  requireSignedInUser();
  validateMediaFile(file);

  const signal = options && options.signal;

  if (signal && signal.aborted) {
    throw new DOMException("The upload was cancelled.", "AbortError");
  }

  const urlResult = await createUploadUrlCall({
    fileName: file.name,
    contentType: file.type,
    size: file.size
  });

  const uploadInfo = validateUploadInfo(getCallableData(urlResult));
  const uploadHeaders = buildUploadHeaders(
    uploadInfo.headers,
    file.type
  );

  let uploadResponse;

  try {
    uploadResponse = await fetch(uploadInfo.uploadUrl, {
      method: "PUT",
      headers: uploadHeaders,
      body: file,
      mode: "cors",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal
    });
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw error;
    }

    throw new Error(
      "Could not upload to media storage. Check your connection and try again."
    );
  }

  if (!uploadResponse.ok) {
    throw new Error(
      `Media upload failed (HTTP ${uploadResponse.status}). Please try again.`
    );
  }

  let finalizeResult;

  try {
    finalizeResult = await finalizeUploadCall({
      uploadId: uploadInfo.uploadId,
      objectKey: uploadInfo.objectKey,
      fileName: file.name,
      contentType: file.type,
      size: file.size
    });
  } catch (error) {
    throw new Error(
      "The file reached storage, but VEEKORA could not confirm its media record. Please refresh your media list or contact support before uploading it again."
    );
  }

  const media = getCallableData(finalizeResult);

  if (
    typeof media.mediaId !== "string" ||
    !media.mediaId.trim() ||
    typeof media.objectKey !== "string" ||
    !media.objectKey.trim()
  ) {
    throw new Error(
      "The file was uploaded, but its media record could not be confirmed. Please contact support before uploading it again."
    );
  }

  return {
    mediaId: media.mediaId,
    objectKey: media.objectKey,
    deliveryUrl:
      typeof media.deliveryUrl === "string" ? media.deliveryUrl : null,
    thumbnailUrl:
      typeof media.thumbnailUrl === "string" ? media.thumbnailUrl : null,
    fileName: file.name,
    contentType: file.type,
    size: file.size
  };
}

/**
 * Ask the backend to delete or schedule deletion of a media item.
 *
 * VEEKORA backend policy must enforce:
 * - Do not delete media while any selected destination still needs it.
 * - Start the 72-hour retention period only after every selected destination
 *   has published successfully.
 * - Keep media when a destination fails and retries remain possible.
 * - Do not delete media still referenced by another active post.
 * - A manual deletion may remove the object only when no other active post
 *   references it and applicable product/account policies permit deletion.
 *
 * Historical published-post records must remain in Firestore after R2 deletion.
 * The browser never deletes an R2 object directly.
 */
export async function deleteMedia(mediaId) {
  requireSignedInUser();

  if (typeof mediaId !== "string" || !mediaId.trim()) {
    throw new TypeError("A valid media ID is required.");
  }

  const result = await requestDeletionCall({
    mediaId: mediaId.trim()
  });

  return getCallableData(result);
}

/**
 * Check whether a MIME type is accepted by this uploader.
 * This is not a substitute for backend validation.
 */
export function isSupportedMediaType(mimeType) {
  return typeof mimeType === "string" &&
    ALLOWED_MEDIA_TYPES.has(mimeType.toLowerCase().trim());
}

/**
 * Return a fresh array of MIME types accepted by this uploader.
 */
export function getSupportedMediaTypes() {
  return Array.from(ALLOWED_MEDIA_TYPES);
}
