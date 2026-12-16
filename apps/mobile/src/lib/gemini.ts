import { getApiBaseUrl } from './api';
import { useAuthStore } from '../store/useAuthStore';
import type { ProductCatalogData } from '../store/useDraftStore';

/**
 * Helper to determine MIME type from a file URI
 */
function getMimeType(uri: string, defaultType: string): string {
  const extension = uri.split('.').pop()?.toLowerCase();
  switch (extension) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    case 'm4a':
    case 'mp4':
      return 'audio/mp4';
    case 'mp3':
      return 'audio/mp3';
    case 'wav':
      return 'audio/wav';
    case 'caf':
      return 'audio/x-caf';
    case 'aac':
      return 'audio/aac';
    default:
      return defaultType;
  }
}

/**
 * Multimodal AI function to generate structured product catalog data
 * from an artisan's craft photo and optional spoken voice note.
 */
export async function generateProductCatalog(
  imageUri: string,
  audioUri?: string | null,
): Promise<ProductCatalogData> {
  const token = useAuthStore.getState().session?.access_token;
  if (!token) throw new Error('Sign in to generate a catalog.');
  const body = new FormData();
  body.append('image', { uri: imageUri, name: 'photo.jpg', type: getMimeType(imageUri, 'image/jpeg') } as any);
  if (audioUri) {
    body.append('audio', { uri: audioUri, name: 'voice.m4a', type: getMimeType(audioUri, 'audio/mp4') } as any);
  }
  const res = await fetch(getApiBaseUrl() + '/catalog/analyze', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token }, body,
  });
  if (!res.ok) throw new Error('Catalog AI unavailable. Retry or enter details manually.');
  return res.json();
}
