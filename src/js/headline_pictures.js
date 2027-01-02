// The pictures of the headline page's cards (docs/home-dashboard.md, "Headline page").
// The app's own preview rules say where a picture is (components/ImagePreviewer.jsx, with
// the image proxy); a card is small, so a source that has smaller sizes is asked for one.
import { requestPreview, supportsMediaPreview } from '../components/ImagePreviewer';
import { RE_IMGUR_ALBUM, RE_IMGUR_SINGLE, RE_TWIMG } from './image_url_detect';
import { getImageProxyConfig, imgurCandidates, twimgOrigFormat, twimgSmallCandidates } from './image_proxy';

const RE_YTIMG = /^https?:\/\/i\.ytimg\.com\/vi\/([\w-]{9,12})\//i;

// imgur: 1024 px for a large card, 320 px for a small one, of a GIF its first frame.
// YouTube: 16:9 at 1280 px, which old videos lack, and at 320 px.
function smallerAddresses(href, large) {
  const video = RE_YTIMG.exec(href);
  if (video) return [`https://i.ytimg.com/vi/${video[1]}/${large ? 'hq720' : 'mqdefault'}.jpg`];
  const tweet = RE_TWIMG.exec(href);
  if (tweet) return twimgSmallCandidates(tweet[1], twimgOrigFormat(tweet[2] || tweet[3]), getImageProxyConfig());
  const imgur = !RE_IMGUR_ALBUM.test(href) && RE_IMGUR_SINGLE.exec(href);
  if (imgur) return imgurCandidates(imgur[1] + (large ? 'h' : 'm'), ['jpg'], getImageProxyConfig());
  return [];
}

function addressesIn(preview) {
  if (preview.type === 'album') return addressesIn(preview.images[0] || { type: 'none' });
  if (preview.type === 'iframe') return preview.poster || [];
  return !preview.type || preview.type === 'image' ? preview.srcset || [preview.src] : [];
}

// The addresses to try for the picture at `href`, best first, each worked out only when
// the one before has failed.
export async function* pictureAddresses(href, large) {
  yield* smallerAddresses(href, large);
  // The service says it is a picture, as the one a news page names: the rules, which tell
  // by the address, need not know it.
  if (!supportsMediaPreview(href)) return void (yield href);
  const preview = await requestPreview(href).catch(() => null);
  if (preview) yield* addressesIn(preview);
}

// What became of each picture, for the real page and its live copy together: a picture is
// { src, loaded, failed }. The pages report how their <img> of `src` went.
export class HeadlinePictures {
  constructor(addressesOf = pictureAddresses) {
    this._addressesOf = addressesOf;
    this._pictures = new Map();
    this._addresses = new Map();
    this._listeners = new Set();
    this.onChange = fn => {
      this._listeners.add(fn);
      return () => this._listeners.delete(fn);
    };
  }

  // Null before it is wanted.
  get(href, large) {
    return this._pictures.get(keyOf(href, large)) || null;
  }

  // A card with it is near the reader.
  want(href, large) {
    const key = keyOf(href, large);
    if (this._pictures.has(key)) return;
    this._addresses.set(key, this._addressesOf(href, large));
    this._next(key);
  }

  // YouTube answers for a still it lacks with a 120 px placeholder, which loads.
  loadedAt(href, large, src, width) {
    if (RE_YTIMG.test(src) && width <= 120) return this.failedAt(href, large, src);
    const key = keyOf(href, large);
    const picture = this._pictures.get(key);
    if (picture?.src === src && !picture.loaded) this._set(key, { ...picture, loaded: true });
  }

  failedAt(href, large, src) {
    const key = keyOf(href, large);
    if (this._pictures.get(key)?.src === src) this._next(key);
  }

  // A new list: what failed is tried again.
  retry() {
    for (const [key, { failed }] of this._pictures) if (failed) this._pictures.delete(key);
    this._tell();
  }

  async _next(key) {
    this._set(key, { src: null, loaded: false, failed: false });
    let src = null;
    try {
      src = (await this._addresses.get(key).next()).value || null;
    } catch {
      // No address left.
    }
    this._set(key, { src, loaded: false, failed: !src });
  }

  _set(key, picture) {
    this._pictures.set(key, picture);
    this._tell();
  }

  _tell() {
    this._listeners.forEach(fn => fn());
  }
}

const keyOf = (href, large) => (large ? 'large ' : 'small ') + href;
