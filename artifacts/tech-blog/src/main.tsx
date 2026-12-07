import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import { AppErrorBoundary, reloadOnceForStaleChunk } from "@/components/AppErrorBoundary";

// After a publish, fingerprinted route chunks from the previous deployment no
// longer exist. Vite fires this event when a lazy import fails — reload once
// so open tabs pick up the new version instead of showing a blank screen.
window.addEventListener("vite:preloadError", (event) => {
  // Always suppress Vite's rethrow — even when the reload cooldown blocks a
  // second reload, rethrowing would just crash the app. The error boundary
  // and route fallback handle the degraded state instead.
  event.preventDefault();
  reloadOnceForStaleChunk();
});

const root = document.getElementById("root")!;
const initialArticle = document.getElementById("initial-article");
if (initialArticle) {
  // Keep the first response readable through the maintenance and article queries.
  // The article, maintenance screen and error views each render a headline.
  root.hidden = true;
  const handoff = new MutationObserver(() => {
    if (!root.querySelector("h1")) return;
    handoff.disconnect();
    initialArticle.remove();
    document.querySelectorAll("[data-initial-article-schema]").forEach(element => element.remove());
    root.hidden = false;
  });
  handoff.observe(root, { childList: true, subtree: true });
}

createRoot(root).render(
  <AppErrorBoundary>
    <App />
  </AppErrorBoundary>,
);
