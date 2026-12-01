// Smaller thumbnails keep the vision request fast and cheap; layout planning
// does not need print resolution.
export const MAX_THUMBNAIL_SIZE = 256;
export const THUMBNAIL_QUALITY = 0.6;

export function loadImageElement(url: string, crossOrigin = false) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    if (crossOrigin) {
      image.crossOrigin = 'anonymous';
    }
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Unable to read this image.'));
    image.src = url;
  });
}

export function createThumbnail(image: HTMLImageElement) {
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  const scale = Math.min(1, MAX_THUMBNAIL_SIZE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Unable to prepare this image.');
  }
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return {
    width,
    height,
    thumbnail: canvas.toDataURL('image/jpeg', THUMBNAIL_QUALITY),
  };
}
