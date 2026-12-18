/* VEEKORA shared frontend behaviour.
   This file currently supports the public landing page.
   Authentication, wallet changes and publishing remain server-controlled. */

(() => {
  "use strict";

  const THEME_KEY = "veekora-theme";
  const root = document.documentElement;

  // Apply the saved theme, using light mode as the default.
  function applyTheme(theme) {
    const selectedTheme = theme === "dark" ? "dark" : "light";

    root.dataset.theme = selectedTheme;

    document.body.classList.toggle(
      "dark-theme",
      selectedTheme === "dark"
    );

    const themeButton = document.querySelector(".theme-toggle");

    if (themeButton) {
      themeButton.setAttribute(
        "aria-label",
        selectedTheme === "dark"
          ? "Switch to light theme"
          : "Switch to dark theme"
      );

      themeButton.setAttribute(
        "aria-pressed",
        String(selectedTheme === "dark")
      );

      const label = themeButton.querySelector(".theme-toggle-text");

      if (label) {
        label.textContent =
          selectedTheme === "dark" ? "Dark theme" : "Light theme";
      }
    }

    try {
      localStorage.setItem(THEME_KEY, selectedTheme);
    } catch (error) {
      // The page still works if browser storage is unavailable.
    }
  }

  let initialTheme = "light";

  try {
    initialTheme = localStorage.getItem(THEME_KEY) || "light";
  } catch (error) {
    // Use the light theme if browser storage is unavailable.
  }

  applyTheme(initialTheme);

  // Public landing-page theme switch.
  const themeButton = document.querySelector(".theme-toggle");

  if (themeButton) {
    themeButton.addEventListener("click", () => {
      const nextTheme =
        root.dataset.theme === "dark" ? "light" : "dark";

      applyTheme(nextTheme);
    });
  }

  // Responsive landing-page navigation.
  const menuButton = document.querySelector(".menu-toggle");
  const navigation = document.querySelector("#primary-navigation");

  function closeNavigation() {
    if (!menuButton || !navigation) return;

    menuButton.setAttribute("aria-expanded", "false");
    menuButton.setAttribute(
      "aria-label",
      "Open navigation menu"
    );

    navigation.classList.remove("is-open");
    document.body.classList.remove("menu-open");
  }

  if (menuButton && navigation) {
    menuButton.addEventListener("click", () => {
      const isOpen =
        menuButton.getAttribute("aria-expanded") === "true";

      menuButton.setAttribute(
        "aria-expanded",
        String(!isOpen)
      );

      menuButton.setAttribute(
        "aria-label",
        isOpen
          ? "Open navigation menu"
          : "Close navigation menu"
      );

      navigation.classList.toggle("is-open", !isOpen);

      document.body.classList.toggle(
        "menu-open",
        !isOpen
      );
    });

    navigation.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", closeNavigation);
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        closeNavigation();
      }
    });

    window.addEventListener("resize", () => {
      if (window.matchMedia("(min-width: 769px)").matches) {
        closeNavigation();
      }
    });
  }

  // Register the service worker for installability and offline shell support.
  if ("serviceWorker" in navigator && window.isSecureContext) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register(
        "./service-worker.js",
        { scope: "./" }
      ).catch((error) => {
        // A service-worker failure must not prevent the website from working.
        console.warn(
          "VEEKORA offline support could not be enabled.",
          error
        );
      });
    });
  }
})();
