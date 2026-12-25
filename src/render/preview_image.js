// What the image viewer opens for `target`, a loaded inline preview image, or
// null for anything else.
export function previewedImage(target) {
  if (
    target?.tagName !== "IMG" ||
    !target.classList.contains("hyperLinkPreview") ||
    !(target.naturalWidth > 0 && target.naturalHeight > 0)
  )
    return null;
  const src = target.currentSrc || target.src;
  return src
    ? {
        src,
        width: target.naturalWidth,
        height: target.naturalHeight,
        alt: target.alt,
        referrerPolicy: target.referrerPolicy,
        trigger: target,
      }
    : null;
}
