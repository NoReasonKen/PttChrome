import { useEffect, useRef, useSyncExternalStore } from "react";
import { scrollerOf } from "./useHeadlines";

const NONE = () => null;
const never = () => NONE;

// What became of a card's picture (js/headline_pictures.js), or null.
export function usePicture(pictures, href, large) {
  return useSyncExternalStore(
    href ? pictures.onChange : never,
    href ? () => pictures.get(href, large) : NONE,
  );
}

// Asks for the pictures of the cards within a screen of the visible part, while this page
// is the one the reader sees: not on another tab, under an opened article, or on the page
// behind the live copy. Every [data-headline-picture] under `ref` is a card's.
export function useNearPictures(ref, mainView, pictures) {
  const near = useRef(new Set());
  const watch = useRef(null);
  const look = useRef(() => {
    if (mainView.rootElement() !== scrollerOf(ref.current)) return;
    for (const el of near.current) {
      if (!el.isConnected) near.current.delete(el);
      else pictures.want(el.dataset.headlinePicture, el.dataset.large === "");
    }
  }).current;

  useEffect(() => {
    const page = scrollerOf(ref.current);
    const seen = near.current;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          if (isIntersecting) seen.add(target);
          else seen.delete(target);
        }
        look();
      },
      { root: page, rootMargin: "100% 0px" },
    );
    watch.current = observer;
    // The live copy comes to the reader without a change of its own.
    page.addEventListener("scroll", look, { passive: true });
    const stop = mainView.onChange(() =>
      queueMicrotask(() => ref.current && look()),
    );
    return () => {
      observer.disconnect();
      seen.clear();
      page.removeEventListener("scroll", look);
      stop();
    };
  }, [ref, mainView, look]);

  // Watching an element watched already changes nothing.
  useEffect(() => {
    for (const el of ref.current.querySelectorAll("[data-headline-picture]"))
      watch.current.observe(el);
    look();
  });
}
