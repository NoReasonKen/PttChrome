// The pictures of the headline page's cards (src/js/headline_pictures.js,
// docs/home-dashboard.md "Headline page"): which addresses a picture is tried at, and one
// record of what loaded for the real page and its live copy.
import { HeadlinePictures, pictureAddresses } from '../../src/js/headline_pictures';
import { resetImageProxyConfig, setImageProxyConfig } from '../../src/js/image_proxy';

const W = 'https://proxy.example';
const all = async (href, large) => {
  const list = [];
  for await (const address of pictureAddresses(href, large)) list.push(address);
  return list;
};

describe('pictureAddresses', () => {
  beforeEach(() => setImageProxyConfig({ enabled: true, base: W }));
  afterEach(() => {
    resetImageProxyConfig();
    vi.unstubAllGlobals();
  });

  test('imgur: a smaller size through the proxy, then directly, then the picture itself', async () => {
    expect(await all('https://i.imgur.com/pXiPrb2.jpeg', false)).toEqual([
      `${W}/pXiPrb2m.jpg`, 'https://i.imgur.com/pXiPrb2m.jpg',
      `${W}/pXiPrb2.webp`, 'https://i.imgur.com/pXiPrb2.webp', 'https://i.imgur.com/pXiPrb2.jpeg'
    ]);
    expect((await all('https://i.imgur.com/pXiPrb2.jpeg', true))[0]).toBe(`${W}/pXiPrb2h.jpg`);
  });

  test('the image proxy setting is followed', async () => {
    setImageProxyConfig({ enabled: false });
    expect((await all('https://i.imgur.com/pXiPrb2.jpeg', false))[0]).toBe('https://i.imgur.com/pXiPrb2m.jpg');
    expect((await all('https://pbs.twimg.com/media/NoProxy.jpg', false))[0])
      .toBe('https://pbs.twimg.com/media/NoProxy.jpg:small');
  });

  test('twimg: the small size first', async () => {
    expect((await all('https://pbs.twimg.com/media/Hag2KRLakAAGTLL.jpg', true)).slice(0, 3)).toEqual([
      `${W}/twimg/small/Hag2KRLakAAGTLL.jpg`, 'https://pbs.twimg.com/media/Hag2KRLakAAGTLL.jpg:small',
      `${W}/twimg/orig/Hag2KRLakAAGTLL.jpg`
    ]);
  });

  test('a video still in the size of the card', async () => {
    const still = 'https://i.ytimg.com/vi/rkCWGg2YvWY/hqdefault.jpg';
    expect(await all(still, false)).toEqual(['https://i.ytimg.com/vi/rkCWGg2YvWY/mqdefault.jpg', still]);
    expect(await all(still, true)).toEqual(['https://i.ytimg.com/vi/rkCWGg2YvWY/hq720.jpg', still]);
    expect((await all('https://youtu.be/rkCWGg2YvWY', true))[0]).toBe('https://i.ytimg.com/vi/rkCWGg2YvWY/hq720.jpg');
  });

  test('an album shows its first picture', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => ({
      data: { images: [{ link: 'https://i.imgur.com/first01.png' }, { link: 'https://i.imgur.com/other01.png' }] }
    }) })));
    expect(await all('https://imgur.com/a/bIhFcRU', false)).toEqual([
      `${W}/first01.webp`, 'https://i.imgur.com/first01.webp', 'https://i.imgur.com/first01.png'
    ]);
  });

  test('any other picture as it is; a video has none', async () => {
    expect(await all('https://i.mopix.cc/gpsVfm.jpg', true)).toEqual(['https://i.mopix.cc/gpsVfm.jpg']);
    expect(await all('https://example.com/a.mp4', true)).toEqual([]);
  });

  test('a news page\'s own picture, whose address need not look like one', async () => {
    const picture = 'https://news.example/photo.php?id=42&w=800';
    expect(await all(picture, true)).toEqual([picture]);
  });
});

describe('HeadlinePictures', () => {
  const settle = () => new Promise(resolve => setTimeout(resolve));
  const store = (addresses = ['a1', 'a2']) => {
    const asked = [];
    const pictures = new HeadlinePictures(async function* (href, large) {
      asked.push([href, large]);
      yield* addresses;
    });
    return { pictures, asked };
  };

  test('a picture nobody wants is not asked for; wanted twice, it is asked for once', async () => {
    const { pictures, asked } = store();
    expect(pictures.get('x', false)).toBeNull();
    pictures.want('x', false);
    pictures.want('x', false);
    await settle();
    expect(asked).toEqual([['x', false]]);
    expect(pictures.get('x', false)).toEqual({ src: 'a1', loaded: false, failed: false });
    expect(pictures.get('x', true), 'a large card is another size').toBeNull();
  });

  test('the next address follows one that fails, for both pages together', async () => {
    const { pictures } = store();
    const heard = vi.fn();
    pictures.onChange(heard);
    pictures.want('x', false);
    await settle();
    // The real page and its copy both had the picture on the way.
    pictures.failedAt('x', false, 'a1');
    pictures.failedAt('x', false, 'a1');
    await settle();
    expect(pictures.get('x', false)).toEqual({ src: 'a2', loaded: false, failed: false });
    pictures.loadedAt('x', false, 'a2');
    expect(pictures.get('x', false)).toEqual({ src: 'a2', loaded: true, failed: false });
    expect(heard).toHaveBeenCalled();
  });

  test('no address left: failed, until a new list tries again', async () => {
    const { pictures, asked } = store(['a1']);
    pictures.want('x', false);
    await settle();
    pictures.failedAt('x', false, 'a1');
    await settle();
    expect(pictures.get('x', false)).toMatchObject({ src: null, failed: true });
    pictures.want('x', false);
    await settle();
    expect(asked).toHaveLength(1);
    pictures.retry();
    expect(pictures.get('x', false)).toBeNull();
    pictures.want('x', false);
    await settle();
    expect(asked).toHaveLength(2);
  });

  test('the placeholder for a missing video still is no picture', async () => {
    const { pictures } = store(['https://i.ytimg.com/vi/rkCWGg2YvWY/hq720.jpg', 'https://i.ytimg.com/vi/rkCWGg2YvWY/hqdefault.jpg']);
    pictures.want('x', true);
    await settle();
    pictures.loadedAt('x', true, 'https://i.ytimg.com/vi/rkCWGg2YvWY/hq720.jpg', 120);
    await settle();
    expect(pictures.get('x', true)).toMatchObject({ src: 'https://i.ytimg.com/vi/rkCWGg2YvWY/hqdefault.jpg', loaded: false });
    pictures.loadedAt('x', true, 'https://i.ytimg.com/vi/rkCWGg2YvWY/hqdefault.jpg', 480);
    expect(pictures.get('x', true).loaded).toBe(true);
  });

  test('addresses that cannot be worked out are a failure', async () => {
    const pictures = new HeadlinePictures(async function* () { throw new Error('offline'); });
    pictures.want('x', false);
    await settle();
    expect(pictures.get('x', false).failed).toBe(true);
  });
});
