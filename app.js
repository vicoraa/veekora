/*
 * VEEKORA — Shared frontend controller
 *
 * Responsibilities:
 * - Apply and persist the user's light/dark theme preference.
 * - Keep theme controls accessible and synchronize theme changes across tabs.
 * - Control public-site navigation when those elements exist.
 * - Handle password visibility independently of Firebase module loading.
 * - Register the service worker for the public offline shell.
 *
 * Authentication, billing, account entitlements, publishing and media operations
 * remain controlled by Firebase/backend services, not by this file.
 */

(() => {
  "use strict";

  const THEME_KEY = "veekora-theme";
  const root = document.documentElement;
  const body = document.body;

  function normalizeTheme(value) {
    return value === "dark" ? "dark" : "light";
  }

  function applyTheme(value, persist = false) {
    const theme = normalizeTheme(value);
    root.dataset.theme = theme;

    if (body) body.classList.toggle("dark-theme", theme === "dark");

    const themeButton = document.querySelector(".theme-toggle");
    if (themeButton) {
      const isDark = theme === "dark";
      const labelText = isDark ? "Switch to light theme" : "Switch to dark theme";
      themeButton.setAttribute("aria-label", labelText);
      themeButton.setAttribute("aria-pressed", String(isDark));
      themeButton.setAttribute("title", labelText);
      const label = themeButton.querySelector(".theme-toggle-text");
      if (label) label.textContent = isDark ? "Dark theme" : "Light theme";
    }

    if (persist) {
      try {
        localStorage.setItem(THEME_KEY, theme);
      } catch (_) {}
    }
    return theme;
  }

  let savedTheme = "light";
  try {
    savedTheme = normalizeTheme(localStorage.getItem(THEME_KEY));
  } catch (_) {
    savedTheme = normalizeTheme(root.dataset.theme);
  }
  applyTheme(savedTheme);

  const themeButton = document.querySelector(".theme-toggle");
  if (themeButton) {
    themeButton.addEventListener("click", () => {
      const currentTheme = normalizeTheme(root.dataset.theme);
      applyTheme(currentTheme === "dark" ? "light" : "dark", true);
    });
  }

  window.addEventListener("storage", (event) => {
    if (event.key === THEME_KEY) applyTheme(event.newValue);
  });

  // Password visibility works independently of Firebase module loading.
  // Capture phase prevents older page-level handlers from toggling twice.
  document.addEventListener("click", (event) => {
    const button = event.target.closest(".password-toggle");
    if (!button) return;

    event.stopImmediatePropagation();

    const inputId =
      button.dataset.passwordTarget ||
      button.getAttribute("aria-controls");

    if (!inputId) return;

    const passwordInput = document.getElementById(inputId);

    if (
      !passwordInput ||
      !["password", "text"].includes(passwordInput.type)
    ) return;

    const willShow = passwordInput.type === "password";

    passwordInput.type = willShow ? "text" : "password";
    button.textContent = willShow ? "Hide" : "Show";
    button.setAttribute("aria-pressed", String(willShow));

    const fieldName =
      inputId === "confirm-password"
        ? "confirm password"
        : "password";

    button.setAttribute(
      "aria-label",
      `${willShow ? "Hide" : "Show"} ${fieldName}`
    );
  }, true);

  const menuButton = document.querySelector(".menu-toggle");
  const navigation = document.querySelector("#primary-navigation");

  function closeNavigation(options = {}) {
    if (!menuButton || !navigation) return;

    const { returnFocus = false } = options;
    const wasOpen =
      menuButton.getAttribute("aria-expanded") === "true";

    menuButton.setAttribute("aria-expanded", "false");
    menuButton.setAttribute("aria-label", "Open navigation menu");
    navigation.classList.remove("is-open");

    if (body) body.classList.remove("menu-open");

    if (returnFocus && wasOpen) menuButton.focus();
  }

  if (menuButton && navigation) {
    menuButton.addEventListener("click", () => {
      const nextOpen =
        menuButton.getAttribute("aria-expanded") !== "true";

      menuButton.setAttribute("aria-expanded", String(nextOpen));
      menuButton.setAttribute(
        "aria-label",
        nextOpen ? "Close navigation menu" : "Open navigation menu"
      );

      navigation.classList.toggle("is-open", nextOpen);

      if (body) body.classList.toggle("menu-open", nextOpen);
    });

    navigation.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => closeNavigation());
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        closeNavigation({ returnFocus: true });
      }
    });

    document.addEventListener("pointerdown", (event) => {
      if (
        menuButton.getAttribute("aria-expanded") === "true" &&
        !event.target.closest(".site-header")
      ) {
        closeNavigation();
      }
    });

    const desktopLayout = window.matchMedia("(min-width: 761px)");

    const handleLayoutChange = () => {
      if (desktopLayout.matches) closeNavigation();
    };

    if (typeof desktopLayout.addEventListener === "function") {
      desktopLayout.addEventListener("change", handleLayoutChange);
    } else if (typeof desktopLayout.addListener === "function") {
      desktopLayout.addListener(handleLayoutChange);
    }
  }

  if ("serviceWorker" in navigator && window.isSecureContext) {
    window.addEventListener("load", () => {
      navigator.serviceWorker
        .register("./service-worker.js", {
          scope: "./",
          updateViaCache: "none"
        })
        .catch((error) => {
          console.warn(
            "VEEKORA offline support could not be enabled.",
            error
          );
        });
    }, { once: true });
  }
})();
