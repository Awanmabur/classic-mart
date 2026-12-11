(() => {
  'use strict';

  function fallbackFor(image) {
    if (!(image instanceof HTMLImageElement)) return;
    const picture = image.parentElement;
    if (picture?.localName === 'picture' && image.currentSrc !== image.src) {
      const sources = picture.querySelectorAll('source');
      if (sources.length) {
        sources.forEach((source) => source.remove());
        return;
      }
    }
    const declared = image.getAttribute('data-fallback-src');
    const kind = image.dataset.imageFallback;
    const isProduct = kind === 'product' || (!kind && image.closest(
      '.product-card, .catalog-product-card, .wishlist-card, .profile-product, .person-card',
    ));
    const fallback = declared === '/assets/product-placeholder.svg' || declared === '/assets/image-placeholder.svg'
      ? declared
      : isProduct ? '/assets/product-placeholder.svg' : '/assets/image-placeholder.svg';
    if (image.src === new URL(fallback, image.baseURI).href && !image.hasAttribute('srcset')) return;
    image.removeAttribute('srcset');
    image.dataset.classicMartImageFallback = 'true';
    image.src = fallback;
  }

  document.addEventListener(
    'error',
    (event) => {
      if (event.target instanceof HTMLImageElement) fallbackFor(event.target);
    },
    true,
  );

  for (const image of document.images) {
    if (image.complete && image.naturalWidth === 0) fallbackFor(image);
  }
})();
