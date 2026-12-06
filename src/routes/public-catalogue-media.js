import { Router } from 'express';
import { AppError, asyncHandler } from '../core/errors.js';
import { createPublicCatalogueImageCache, publicCatalogueImageRevision } from '../services/public-catalogue-image-cache.js';
import { readablePublicCatalogueImage } from '../services/public-catalogue-media.js';
import { sendCatalogueImage } from './media.js';

const router = Router();
const imageCache = createPublicCatalogueImageCache();

router.get('/media/catalogue/:publicId', asyncHandler(async (request, response, next) => {
  const initial = await readablePublicCatalogueImage(request.params.publicId);
  if (!initial) return next();
  const revision = publicCatalogueImageRevision(initial.media);
  return sendCatalogueImage(request, response, initial, async (key, object) => {
    const current = await readablePublicCatalogueImage(request.params.publicId);
    if (!current || publicCatalogueImageRevision(current.media) !== revision) {
      throw new AppError('Image not found.', 404, 'MEDIA_NOT_FOUND');
    }
    imageCache.set(key, revision, object);
  }, {
    readObject: key => imageCache.load(key, revision),
    getCachedObject: key => imageCache.get(key, revision),
  });
}));

export default router;
