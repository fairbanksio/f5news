import React from 'react';
import placeholderSrc from '../assets/placeholder.png?inline';
import axiosLogoSrc from '../assets/axios-logo.png';
import reutersLogoSrc from '../assets/reuters-logo.png';
import politicoCoverSrc from '../assets/politico-cover.jpg';
import techdirtLogoSrc from '../assets/techdirt-logo.png';
import cnnLogoSrc from '../assets/cnn-logo.jpg';
import cspanCoverSrc from '../assets/cspan-cover.webp';
import laTimesLogoSrc from '../assets/la-times-logo.png';
import newsdayLogoSrc from '../assets/newsday-logo.jpg';
import apNewsCoverSrc from '../assets/ap-news-cover.png';
import { fireEvent, screen } from '@testing-library/react';
import { render } from '../test-utils';
import { ModalContext } from '../Contexts/ModalContext';
import { PostCard, getHeatTone, neutralCardTone } from './PostCard';
import { trackPostSelection } from '../analytics';

vi.mock('../analytics', () => ({
  trackPostSelection: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

const post = {
  title: 'Existing headline',
  url: 'https://example.com/story',
  thumbnail: 'https://example.com/image.jpg',
  commentCount: 12,
  upvoteCount: 542,
  created_utc: Math.floor(Date.now() / 1000),
  domain: 'example.com',
  commentLink: '/r/news/comments/abc123/example',
  post_hint: 'image',
};

const renderPostCard = setModalData =>
  render(
    <ModalContext.Provider value={{ setModalData }}>
      <PostCard post={post} elId={0} />
    </ModalContext.Provider>
  );

describe('PostCard', () => {
  test('uses the original F5 News semantic heat colors for hot posts', () => {
    expect(getHeatTone(100)).toMatchObject({
      description: 'Rising',
      intensity: 1,
      heatColor: 'trending',
      cardBg: {
        light: 'trending',
        dark: 'trending',
      },
    });
    expect(getHeatTone(250)).toMatchObject({
      description: 'Hot',
      intensity: 2,
      heatColor: 'hot',
      cardBg: {
        light: 'hot',
        dark: 'hot',
      },
    });
    expect(getHeatTone(500)).toMatchObject({
      description: 'F5 O Clock',
      intensity: 3,
      heatColor: 'f5oclock',
      cardBg: {
        light: 'f5oclock',
        dark: 'f5oclock',
      },
    });
    expect(getHeatTone(5438)).toMatchObject({
      description: 'Surging',
      intensity: 4,
      heatColor: 'f5oclockStrong',
      cardBg: {
        light: 'f5oclockStrong',
        dark: 'f5oclockStrong',
      },
    });
    expect(getHeatTone(13683)).toMatchObject({
      description: 'Front Page',
      intensity: 5,
      heatColor: 'f5oclockPeak',
      cardBg: {
        light: 'f5oclockPeak',
        dark: 'f5oclockPeak',
      },
    });
    expect(getHeatTone(5438).cardBg.light).not.toBe(getHeatTone(13683).cardBg.light);
    expect(getHeatTone(5438).cardBg.dark).not.toBe(getHeatTone(13683).cardBg.dark);
  });

  test('renders clear article and reddit actions', () => {
    renderPostCard(vi.fn());

    expect(
      screen
        .getAllByRole('link')
        .filter(link => link.getAttribute('href') === post.url)
    ).toHaveLength(2);
    expect(screen.getAllByLabelText(/open reddit comments for existing headline/i).length).toBeGreaterThan(0);
    expect(screen.getByText('example.com')).toBeInTheDocument();
  });

  test('tracks article and Reddit content selections', () => {
    renderPostCard(vi.fn());
    const redditLinks = screen.getAllByRole('link', {
      name: /open reddit comments for existing headline/i,
    });

    fireEvent.click(screen.getByRole('link', { name: 'Existing headline' }));
    fireEvent.click(redditLinks.at(-1));

    expect(trackPostSelection).toHaveBeenCalledWith({
      contentType: 'article',
      post,
      position: 1,
      subreddit: 'politics',
      viewMode: 'grid',
    });
    expect(trackPostSelection).toHaveBeenCalledWith({
      contentType: 'reddit_comments',
      post,
      position: 1,
      subreddit: 'politics',
      viewMode: 'grid',
    });
  });

  test('links the story image to Reddit comments', () => {
    renderPostCard(vi.fn());

    const redditUrl = `https://reddit.com${post.commentLink}`;
    const redditLinks = screen.getAllByRole('link', {
      name: /open reddit comments for existing headline/i,
    });

    expect(redditLinks[0]).toHaveAttribute('href', redditUrl);

    fireEvent.click(redditLinks[0]);

    expect(trackPostSelection).toHaveBeenCalledWith({
      contentType: 'reddit_comments',
      post,
      position: 1,
      subreddit: 'politics',
      viewMode: 'grid',
    });
  });

  test('colors the card surface instead of rendering a heat badge', () => {
    renderPostCard(vi.fn());

    expect(screen.getByTestId('post-card')).toHaveAttribute('data-heat-intensity', '3');
    expect(screen.queryByText('Heat')).not.toBeInTheDocument();
  });

  test('uses the original gray dark fallback for non-hot cards', () => {
    expect(neutralCardTone.light).toMatchObject({
      bg: 'white',
      borderColor: 'gray.200',
      hoverBorderColor: 'blue.700',
    });
    expect(neutralCardTone.dark).toMatchObject({
      bg: 'gray.900',
      borderColor: 'gray.700',
      hoverBorderColor: 'blue.900',
    });
  });

  test('reserves title space so card actions stay bottom aligned', () => {
    renderPostCard(vi.fn());

    expect(screen.getByTestId('post-card-title-zone')).toHaveStyle({
      minHeight: '72px',
    });
    expect(screen.getByTestId('post-card-actions')).toHaveStyle({
      marginTop: 'auto',
    });
  });

  test('uses an explicit preview action for media posts', () => {
    const setModalData = vi.fn();
    renderPostCard(setModalData);

    fireEvent.click(screen.getByLabelText(/preview image: existing headline/i));

    expect(setModalData).toHaveBeenCalledWith(post);
  });

  test('treats rich video embeds as external articles instead of previews', () => {
    const setModalData = vi.fn();

    render(
      <ModalContext.Provider value={{ setModalData }}>
        <PostCard
          post={{
            ...post,
            post_hint: 'rich:video',
            media: {
              oembed: {
                html: '&lt;iframe src=&quot;https://example.com/embed&quot;&gt;&lt;/iframe&gt;',
              },
            },
          }}
          elId={0}
        />
      </ModalContext.Provider>
    );

    expect(screen.queryByRole('button', { name: /preview/i })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/article/i)).toBeInTheDocument();
    expect(setModalData).not.toHaveBeenCalled();
  });
});

test.each(['spoiler', 'over_18', 'preview_disabled'])('keeps Reddit-supplied previews despite the %s flag', flag => {
  const setModalData = vi.fn();
  const flaggedPost = { ...post, [flag]: true };
  render(
    <ModalContext.Provider value={{ setModalData }}>
      <PostCard post={flaggedPost} elId={0} />
    </ModalContext.Provider>
  );
  fireEvent.click(screen.getByRole('button', { name: /preview image/i }));
  expect(setModalData).toHaveBeenCalledWith(flaggedPost);
});


test('keeps external actions safe and replaces broken thumbnails', () => {
  renderPostCard(vi.fn());
  screen.getAllByRole('link').forEach(link => {
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });
  const image = screen.getByRole('img');
  fireEvent.error(image);
  expect(image).toHaveAttribute('src', placeholderSrc);
});

describe.each([
  ['Axios', 'axios.com', axiosLogoSrc],
  ['Reuters', 'reuters.com', reutersLogoSrc],
  ['CNN', 'cnn.com', cnnLogoSrc, false],
  ['C-SPAN', 'c-span.org', cspanCoverSrc, false],
  ['Los Angeles Times', 'latimes.com', laTimesLogoSrc],
  ['Newsday', 'newsday.com', newsdayLogoSrc, false],
])('%s image fallback', (label, domain, logo, isLogo = true) => {
  const publisherPost = { ...post, domain, url: `https://www.${domain}/story` };

  test.each([null, '', 'default', 'image', 'not-a-url'])('uses the publisher image for an unusable thumbnail: %s', thumbnail => {
    render(<PostCard post={{ ...publisherPost, thumbnail }} elId={0} />);
    const image = screen.getByRole('img', { name: label });
    expect(image).toHaveAttribute('src', logo);
    expect(window.getComputedStyle(image).objectFit).toBe(isLogo ? 'contain' : 'cover');
    expect(window.getComputedStyle(image).backgroundColor).toBe(isLogo ? 'rgb(255, 255, 255)' : 'rgba(0, 0, 0, 0)');
  });

  test('prefers a valid article image and falls back when it fails to load', () => {
    render(<PostCard post={publisherPost} elId={0} />);
    const image = screen.getByRole('img');
    expect(image).toHaveAttribute('src', post.thumbnail);
    expect(window.getComputedStyle(image).objectFit).toBe('cover');
    fireEvent.error(image);
    expect(image).toHaveAttribute('src', logo);
    expect(image).toHaveAccessibleName(label);
    expect(window.getComputedStyle(image).backgroundColor).toBe(isLogo ? 'rgb(255, 255, 255)' : 'rgba(0, 0, 0, 0)');
    fireEvent.error(image);
    expect(image).toHaveAttribute('src', placeholderSrc);
    fireEvent.error(image);
    expect(image).toHaveAttribute('src', placeholderSrc);
  });

  test('replaces tiny decorative images while keeping full-size article images', () => {
    const { rerender } = render(<PostCard post={publisherPost} elId={0} />);
    const image = screen.getByRole('img');
    Object.defineProperties(image, { naturalWidth: { value: 1200, configurable: true }, naturalHeight: { value: 630, configurable: true } });
    fireEvent.load(image);
    expect(image).toHaveAttribute('src', post.thumbnail);
    Object.defineProperties(image, { naturalWidth: { value: 64, configurable: true }, naturalHeight: { value: 64, configurable: true } });
    fireEvent.load(image);
    expect(image).toHaveAttribute('src', logo);
    rerender(<PostCard post={{ ...publisherPost, thumbnail: null }} elId={0} />);
    expect(screen.getByRole('img')).toHaveAttribute('src', logo);
  });
});

describe('Los Angeles Times image fallback', () => {
  test.each(['latimes.com', 'enewspaper.latimes.com'])('uses the bundled image for %s without a cover', hostname => {
    render(<PostCard post={{ ...post, url: `https://${hostname}/story`, thumbnail: null }} elId={0} />);
    expect(screen.getByRole('img', { name: 'Los Angeles Times' })).toHaveAttribute('src', laTimesLogoSrc);
  });

  test('keeps a working 140 px article photo', () => {
    const thumbnail = 'https://example.com/photo.jpg?width=140';
    render(<PostCard post={{ ...post, url: 'https://www.latimes.com/story', thumbnail }} elId={0} />);
    const image = screen.getByRole('img');
    expect(image).toHaveAttribute('src', thumbnail);
    Object.defineProperties(image, { naturalWidth: { value: 140 }, naturalHeight: { value: 90 } });
    fireEvent.load(image);
    expect(image).toHaveAttribute('src', thumbnail);
  });

  test.each(['example.com', 'notlatimes.com', 'latimes.com.example.com'])('uses the generic placeholder for %s', hostname => {
    render(<PostCard post={{ ...post, domain: 'latimes.com', url: `https://${hostname}/story`, thumbnail: null }} elId={0} />);
    expect(screen.getByRole('img')).toHaveAttribute('src', placeholderSrc);
  });
});

describe('Newsday cover fallback', () => {
  const newsdayPost = { ...post, domain: 'newsday.com', url: 'https://www.newsday.com/news/nation/story-a12345' };
  const remoteLogo = 'https://assets.projects.newsday.com/logos/nd-fb-share-logo-600x315.jpg';

  test.each([
    remoteLogo,
    `${remoteLogo}?v=2#cover`,
    'https://example.com/preview.jpg?width=140',
  ])('uses the bundled Newsday image directly for %s', thumbnail => {
    const { rerender } = render(<PostCard post={{ ...newsdayPost, thumbnail }} elId={0} />);
    expect(screen.getByRole('img', { name: 'Newsday' })).toHaveAttribute('src', newsdayLogoSrc);

    rerender(<PostCard post={newsdayPost} elId={0} />);
    expect(screen.getByRole('img')).toHaveAttribute('src', newsdayPost.thumbnail);
  });

  test('only matches the exact publisher and logo hosts', () => {
    const otherThumbnail = remoteLogo.replace('newsday.com/', 'newsday.com.example/');
    const { rerender } = render(<PostCard post={{ ...newsdayPost, thumbnail: otherThumbnail }} elId={0} />);
    expect(screen.getByRole('img')).toHaveAttribute('src', otherThumbnail);

    const otherPost = { ...newsdayPost, url: 'https://www.newsday.com.example/news/nation/story-a12345', thumbnail: null };
    rerender(<PostCard post={otherPost} elId={0} />);
    expect(screen.getByRole('img')).toHaveAttribute('src', placeholderSrc);
  });
});

describe('Times of Israel cover framing', () => {
  const photo = 'https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:pcqzb7h2f5f3hyxvjuphjvdm/bexample';

  test('frames the photo between the headline and byline and clears the crop on fallback', () => {
    render(<PostCard post={{ ...post, thumbnail: photo }} elId={0} />);
    const image = screen.getByRole('img');
    Object.defineProperties(image, { naturalWidth: { value: 1080 }, naturalHeight: { value: 1350 } });
    fireEvent.load(image);
    expect(window.getComputedStyle(image).objectPosition).toMatch(/ 61%$/);
    expect(window.getComputedStyle(image).transform).toBe('translateX(-50%)');
    fireEvent.error(image);
    expect(image).toHaveAttribute('src', placeholderSrc);
    expect(window.getComputedStyle(image).transform).not.toBe('translateX(-50%)');
  });

  test.each([
    [photo, 1200, 800],
    [photo, 900, 1200],
    [photo.replace('pcqzb7h2f5f3hyxvjuphjvdm', 'anotherpublisher'), 1080, 1350],
  ])('leaves other images centered for %s at %i by %i', (thumbnail, width, height) => {
    render(<PostCard post={{ ...post, thumbnail }} elId={0} />);
    const image = screen.getByRole('img');
    Object.defineProperties(image, { naturalWidth: { value: width }, naturalHeight: { value: height } });
    fireEvent.load(image);
    expect(['', 'center', 'center center', '50% 50%']).toContain(window.getComputedStyle(image).objectPosition);
  });
});

describe('The Times cover framing', () => {
  const photo = 'https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:klknudxgybzgrr4nkyjm2owg/bexample';

  test.each([[433, 541], [486, 607]])('frames the photo above its printed headline at %i by %i', (width, height) => {
    render(<PostCard post={{ ...post, thumbnail: photo }} elId={0} />);
    const image = screen.getByRole('img');
    Object.defineProperties(image, { naturalWidth: { value: width }, naturalHeight: { value: height } });
    fireEvent.load(image);
    expect(image).toHaveAttribute('src', photo);
    const style = window.getComputedStyle(image);
    expect(style.objectPosition).toMatch(/ 22%$/);
    expect(style.minWidth).toMatch(/1\.65|277\.2px|346\.5px/);
    expect(style.transform).toBe('translateX(-50%)');

    fireEvent.error(image);
    expect(image).toHaveAttribute('src', placeholderSrc);
    expect(window.getComputedStyle(image).objectPosition).not.toMatch(/ 22%$/);
    expect(window.getComputedStyle(image).transform).not.toBe('translateX(-50%)');
  });

  test.each([
    [photo.replace('feed_fullsize', 'feed_thumbnail'), 433, 541],
    [photo.replace('klknudxgybzgrr4nkyjm2owg/', 'klknudxgybzgrr4nkyjm2owg-other/'), 433, 541],
    [photo, 433, 550],
  ])('leaves other images at their default crop for %s at %i by %i', (thumbnail, width, height) => {
    render(<PostCard post={{ ...post, thumbnail }} elId={0} />);
    const image = screen.getByRole('img');
    Object.defineProperties(image, { naturalWidth: { value: width }, naturalHeight: { value: height } });
    fireEvent.load(image);
    const style = window.getComputedStyle(image);
    expect(['', 'center', 'center center', '50% 50%']).toContain(style.objectPosition);
    expect(style.transform).not.toBe('translateX(-50%)');
  });
});

describe('New York Times cover framing', () => {
  const nytimesPost = { ...post, domain: 'nytimes.com', url: 'https://www.nytimes.com/2026/12/30/opinion/example.html' };
  const photo = 'https://static01.nyt.com/images/2026/12/30/multimedia/example/example-mediumSquareAt3X.jpg';

  test.each([
    [photo, 1800, 1801],
    [photo.replace('.jpg', '-v2.jpg?quality=90'), 1802, 1800],
  ])('fits the verified square cover %s without changing its source or card height', (thumbnail, width, height) => {
    render(<PostCard post={{ ...nytimesPost, thumbnail }} elId={0} />);
    const image = screen.getByRole('img');
    const cardHeight = window.getComputedStyle(image).height;
    expect(['168px', '210px']).toContain(cardHeight);
    expect(window.getComputedStyle(image).objectFit).toBe('cover');

    Object.defineProperties(image, { naturalWidth: { value: width }, naturalHeight: { value: height } });
    fireEvent.load(image);
    expect(image).toHaveAttribute('src', thumbnail);
    expect(window.getComputedStyle(image).objectFit).toBe('contain');
    expect(window.getComputedStyle(image).height).toBe(cardHeight);

    fireEvent.error(image);
    expect(image).toHaveAttribute('src', placeholderSrc);
    expect(window.getComputedStyle(image).objectFit).toBe('cover');
    expect(window.getComputedStyle(image).height).toBe(cardHeight);
  });

  test.each([
    [photo.replace('static01.nyt.com', 'static01.nyt.com.example'), 1800, 1800],
    [photo.replace('mediumSquareAt3X', 'articleLarge'), 1800, 1800],
    [photo, 1800, 1200],
    [photo, 1800, 1803],
  ])('retains the default crop for %s at %i by %i', (thumbnail, width, height) => {
    render(<PostCard post={{ ...nytimesPost, thumbnail }} elId={0} />);
    const image = screen.getByRole('img');
    Object.defineProperties(image, { naturalWidth: { value: width }, naturalHeight: { value: height } });
    fireEvent.load(image);
    expect(image).toHaveAttribute('src', thumbnail);
    expect(window.getComputedStyle(image).objectFit).toBe('cover');
  });
});

describe('Politico cover fallback', () => {
  const politicoPost = { ...post, domain: 'politico.com', url: 'https://www.politico.com/news/story' };
  const photo = 'https://static.politico.com/ab/cd/0123456789abcdef0123456789ab/story.jpg';
  const centeredPositions = ['', 'center', 'center center', '50% 50%'];

  test.each([null, 'https://external-preview.redd.it/example.jpg?width=140'])(
    'uses the supplied graphic for a missing or small article cover: %s',
    thumbnail => {
      render(<PostCard post={{ ...politicoPost, thumbnail }} elId={0} />);
      const image = screen.getByRole('img', { name: 'Politico' });
      expect(image).toHaveAttribute('src', politicoCoverSrc);
      expect(window.getComputedStyle(image).objectFit).toBe('cover');
    },
  );

  test('prefers the article cover and shows the graphic if it fails', () => {
    render(<PostCard post={politicoPost} elId={0} />);
    const image = screen.getByRole('img');
    expect(image).toHaveAttribute('src', post.thumbnail);
    fireEvent.error(image);
    expect(image).toHaveAttribute('src', politicoCoverSrc);
  });

  test('positions a portrait article cover higher and centers its fallback', () => {
    render(<PostCard post={{ ...politicoPost, thumbnail: photo }} elId={0} />);
    const image = screen.getByRole('img');
    Object.defineProperties(image, { naturalWidth: { value: 800 }, naturalHeight: { value: 1200 } });
    fireEvent.load(image);
    expect(['center 12.5%', '50% 12.5%']).toContain(window.getComputedStyle(image).objectPosition);

    fireEvent.error(image);
    expect(image).toHaveAttribute('src', politicoCoverSrc);
    expect(centeredPositions).toContain(window.getComputedStyle(image).objectPosition);
  });

  test.each([
    ['landscape', photo, 1200, 800],
    ['square', photo, 800, 800],
    ['different host', photo.replace('static.politico.com', 'static.politico.com.example'), 800, 1200],
  ])('centers the %s article cover', (_label, thumbnail, width, height) => {
    render(<PostCard post={{ ...politicoPost, thumbnail }} elId={0} />);
    const image = screen.getByRole('img');
    Object.defineProperties(image, { naturalWidth: { value: width }, naturalHeight: { value: height } });
    fireEvent.load(image);
    expect(image).toHaveAttribute('src', thumbnail);
    expect(centeredPositions).toContain(window.getComputedStyle(image).objectPosition);
  });
});

describe('CNN cover fallback', () => {
  const cnnPost = { ...post, domain: 'cnn.com', url: 'https://edition.cnn.com/story' };
  const breakingNewsGraphic = 'https://media.cnn.com/api/v1/images/stellar/prod/150325082132-social-gfx-breaking-news.jpg';

  test.each(['?c=original', '?c=16x9&q=w_800,c_fill'])('uses the local image for the breaking news graphic with %s', query => {
    render(<PostCard post={{ ...cnnPost, thumbnail: `${breakingNewsGraphic}${query}` }} elId={0} />);
    expect(screen.getByRole('img', { name: 'CNN' })).toHaveAttribute('src', cnnLogoSrc);
  });

  test.each([
    'https://media.cnn.com/api/v1/images/stellar/prod/image-20261228040439287.png?c=original',
    `${breakingNewsGraphic.replace('media.cnn.com', 'media.cnn.com.example.org')}?c=original`,
  ])('keeps unrelated images: %s', thumbnail => {
    render(<PostCard post={{ ...cnnPost, thumbnail }} elId={0} />);
    expect(screen.getByRole('img')).toHaveAttribute('src', thumbnail);
  });

  test.each([140, 320])('uses the supplied image for a known %i px preview', width => {
    render(<PostCard post={{ ...cnnPost, thumbnail: `https://external-preview.redd.it/photo.jpg?width=${width}` }} elId={0} />);
    expect(screen.getByRole('img', { name: 'CNN' })).toHaveAttribute('src', cnnLogoSrc);
  });

  test('checks decoded width and keeps a cover above 320 px', () => {
    render(<PostCard post={cnnPost} elId={0} />);
    const image = screen.getByRole('img');
    Object.defineProperties(image, { naturalWidth: { value: 321, configurable: true }, naturalHeight: { value: 180, configurable: true } });
    fireEvent.load(image);
    expect(image).toHaveAttribute('src', post.thumbnail);

    Object.defineProperty(image, 'naturalWidth', { value: 320, configurable: true });
    fireEvent.load(image);
    expect(screen.getByRole('img', { name: 'CNN' })).toHaveAttribute('src', cnnLogoSrc);
  });

  test('keeps small covers on CNN lookalike hosts', () => {
    const otherPost = { ...cnnPost, url: 'https://cnn.com.example.org/story' };
    render(<PostCard post={otherPost} elId={0} />);
    const image = screen.getByRole('img');
    Object.defineProperties(image, { naturalWidth: { value: 140 }, naturalHeight: { value: 78 } });
    fireEvent.load(image);
    expect(image).toHaveAttribute('src', post.thumbnail);
  });
});

describe('C-SPAN cover fallback', () => {
  const cspanPost = { ...post, domain: 'c-span.org', url: 'https://www.c-span.org/program/story' };

  test.each([140, 320])('uses the supplied image for a known %i px preview', width => {
    render(<PostCard post={{ ...cspanPost, thumbnail: `https://external-preview.redd.it/photo.jpg?width=${width}` }} elId={0} />);
    expect(screen.getByRole('img', { name: 'C-SPAN' })).toHaveAttribute('src', cspanCoverSrc);
  });

  test('checks decoded width and keeps a cover above 320 px', () => {
    render(<PostCard post={cspanPost} elId={0} />);
    const image = screen.getByRole('img');
    Object.defineProperties(image, { naturalWidth: { value: 321, configurable: true }, naturalHeight: { value: 180, configurable: true } });
    fireEvent.load(image);
    expect(image).toHaveAttribute('src', post.thumbnail);
    Object.defineProperty(image, 'naturalWidth', { value: 320, configurable: true });
    fireEvent.load(image);
    expect(screen.getByRole('img', { name: 'C-SPAN' })).toHaveAttribute('src', cspanCoverSrc);
  });

  test('keeps small covers on C-SPAN lookalike hosts', () => {
    render(<PostCard post={{ ...cspanPost, url: 'https://c-span.org.example.org/story' }} elId={0} />);
    const image = screen.getByRole('img');
    Object.defineProperties(image, { naturalWidth: { value: 140 }, naturalHeight: { value: 78 } });
    fireEvent.load(image);
    expect(image).toHaveAttribute('src', post.thumbnail);
  });
});

describe('Techdirt cover fallback', () => {
  const techdirtPost = { ...post, domain: 'techdirt.com', url: 'https://www.techdirt.com/story' };

  test.each([
    null,
    'https://external-preview.redd.it/photo.jpg?width=140',
    'https://www.techdirt.com/wp-content/themes/techdirt/assets/images/td-rect-logo-white.png',
  ])('renders the Techdirt image without loading a placeholder: %s', thumbnail => {
    render(<PostCard post={{ ...techdirtPost, thumbnail }} elId={0} />);
    const cover = screen.getByRole('img', { name: 'Techdirt' });
    expect(cover).toHaveAttribute('src', techdirtLogoSrc);
    expect(window.getComputedStyle(cover).objectFit).toBe('contain');
  });

  test('keeps a usable article photo and falls back for small decoded images', () => {
    const { rerender } = render(<PostCard post={techdirtPost} elId={0} />);
    const image = screen.getByRole('img');
    Object.defineProperties(image, { naturalWidth: { value: 1200, configurable: true }, naturalHeight: { value: 800, configurable: true } });
    fireEvent.load(image);
    expect(image).toHaveAttribute('src', post.thumbnail);

    Object.defineProperty(image, 'naturalWidth', { value: 140, configurable: true });
    fireEvent.load(image);
    expect(screen.getByRole('img', { name: 'Techdirt' })).toHaveAttribute('src', techdirtLogoSrc);

    rerender(<PostCard post={{ ...techdirtPost, thumbnail: 'https://cdn.example.com/new.jpg' }} elId={0} />);
    expect(screen.getByRole('img')).toHaveAttribute('src', 'https://cdn.example.com/new.jpg');
    fireEvent.error(screen.getByRole('img'));
    expect(screen.getByRole('img', { name: 'Techdirt' })).toHaveAttribute('src', techdirtLogoSrc);
  });
});

test('uses the AP News cover for missing, broken, and low-resolution article images', () => {
  const apPost = { ...post, domain: 'apnews.com', url: 'https://www.apnews.com/article/story' };
  const fallback = apNewsCoverSrc;
  const { rerender } = render(<PostCard post={{ ...apPost, thumbnail: null }} elId={0} />);
  expect(screen.getByRole('img', { name: 'AP News' })).toHaveAttribute('src', fallback);

  rerender(<PostCard post={apPost} elId={0} />);
  const image = screen.getByRole('img');
  Object.defineProperties(image, { naturalWidth: { value: 1200, configurable: true }, naturalHeight: { value: 800, configurable: true } });
  fireEvent.load(image);
  expect(image).toHaveAttribute('src', apPost.thumbnail);

  Object.defineProperties(image, { naturalWidth: { value: 140, configurable: true }, naturalHeight: { value: 78, configurable: true } });
  fireEvent.load(image);
  expect(image).toHaveAttribute('src', fallback);
  expect(window.getComputedStyle(image).objectFit).toBe('cover');
  fireEvent.error(image);
  expect(image).toHaveAttribute('src', placeholderSrc);

  rerender(<PostCard post={{ ...apPost, thumbnail: 'https://cdn.example.com/broken.jpg' }} elId={0} />);
  fireEvent.error(screen.getByRole('img'));
  expect(screen.getByRole('img', { name: 'AP News' })).toHaveAttribute('src', fallback);
});

test('keeps a small usable cover on other publishers, including AP News lookalike domains', () => {
  const otherPost = { ...post, domain: 'apnews.com', url: 'https://apnews.com.example.org/story' };
  render(<PostCard post={otherPost} elId={0} />);
  const image = screen.getByRole('img');
  Object.defineProperties(image, { naturalWidth: { value: 140 }, naturalHeight: { value: 78 } });
  fireEvent.load(image);
  expect(image).toHaveAttribute('src', otherPost.thumbnail);
});

test('tries a newly available article image after showing a publisher logo', () => {
  const initialPost = { ...post, domain: 'axios.com', url: 'https://axios.com/story', thumbnail: null };
  const { rerender } = render(<PostCard post={initialPost} elId={0} />);
  expect(screen.getByRole('img')).toHaveAttribute('src', axiosLogoSrc);
  rerender(<PostCard post={{ ...initialPost, thumbnail: post.thumbnail }} elId={0} />);
  expect(screen.getByRole('img')).toHaveAttribute('src', post.thumbnail);
});

test('does not brand other publishers or lookalike domains', () => {
  const { rerender } = render(<PostCard post={{ ...post, thumbnail: null }} elId={0} />);
  expect(screen.getByRole('img')).toHaveAttribute('src', placeholderSrc);
  rerender(<PostCard post={{ ...post, domain: 'axios.com', url: 'https://axios.com.example.org/story', thumbnail: null }} elId={0} />);
  expect(screen.getByRole('img')).toHaveAttribute('src', placeholderSrc);
});

test('uses the generic placeholder for tiny images from other publishers', () => {
  renderPostCard(vi.fn());
  const image = screen.getByRole('img');
  Object.defineProperties(image, { naturalWidth: { value: 64 }, naturalHeight: { value: 64 } });
  fireEvent.load(image);
  expect(image).toHaveAttribute('src', placeholderSrc);
});

test('preserves video previews after the Chakra migration', () => {
  const setModalData = vi.fn();
  const videoPost = { ...post, is_video: true, media: { reddit_video: { dash_url: 'https://v.redd.it/video.mpd' } } };
  render(
    <ModalContext.Provider value={{ setModalData }}>
      <PostCard post={videoPost} elId={0} />
    </ModalContext.Provider>
  );
  fireEvent.click(screen.getByRole('button', { name: /preview video/i }));
  expect(setModalData).toHaveBeenCalledWith(videoPost);
});

describe('CBC article cover candidate', () => {
  const candidate = 'https://i.cbc.ca/ais/12345678-1234-1234-1234-123456789abc,123456/full/max/0/default.jpg?im=Crop%3B';
  const cbcPost = { ...post, domain: 'cbc.ca', url: 'https://www.cbc.ca/news/world/example-story-1.1234567',
    thumbnail: 'https://external-preview.redd.it/example.jpg?width=140&height=78', thumbnailCandidate: candidate };

  test.each([140, 320])('tries the candidate before a %i px preview and keeps a full-size photo', width => {
    render(<PostCard post={{ ...cbcPost, thumbnail: `https://external-preview.redd.it/example.jpg?width=${width}` }} elId={0} />);
    const image = screen.getByRole('img');
    expect(image).toHaveAttribute('src', candidate);
    Object.defineProperties(image, { naturalWidth: { value: 321 }, naturalHeight: { value: 64 } });
    fireEvent.load(image);
    expect(image).toHaveAttribute('src', candidate);
    expect(window.getComputedStyle(image).objectFit).toBe('cover');
  });

  test('accepts a full-size photo with a legacy numeric CBC ID', () => {
    const thumbnailCandidate = candidate.replace('12345678-1234-1234-1234-123456789abc,123456', '1.7396992,123456');
    render(<PostCard post={{ ...cbcPost, thumbnailCandidate }} elId={0} />);
    const image = screen.getByRole('img');
    expect(image).toHaveAttribute('src', thumbnailCandidate);
    Object.defineProperties(image, { naturalWidth: { value: 1200 }, naturalHeight: { value: 800 } });
    fireEvent.load(image);
    expect(image).toHaveAttribute('src', thumbnailCandidate);
    fireEvent.error(image);
    expect(image).toHaveAttribute('src', cbcPost.thumbnail);
  });

  test.each(['1.739699,123456', '1.73969922,123456', '2.7396992,123456', '17396992,123456', '1x7396992,123456', '1.739699a,123456', '1.7396992', '1.7396992,', '1.7396992,abc'])('rejects an invalid legacy CBC ID: %s', id => {
    const thumbnailCandidate = candidate.replace('12345678-1234-1234-1234-123456789abc,123456', id);
    render(<PostCard post={{ ...cbcPost, thumbnailCandidate }} elId={0} />);
    expect(screen.getByRole('img')).toHaveAttribute('src', cbcPost.thumbnail);
  });

  test.each([[140, 78], [320, 200], [1200, 63]])('returns to the original for a decoded %ix%i candidate', (width, height) => {
    render(<PostCard post={cbcPost} elId={0} />);
    const image = screen.getByRole('img');
    Object.defineProperties(image, { naturalWidth: { value: width, configurable: true }, naturalHeight: { value: height, configurable: true } });
    fireEvent.load(image);
    expect(image).toHaveAttribute('src', cbcPost.thumbnail);
    Object.defineProperties(image, { naturalWidth: { value: 140, configurable: true }, naturalHeight: { value: 78, configurable: true } });
    fireEvent.load(image);
    expect(image).toHaveAttribute('src', cbcPost.thumbnail);
  });

  test('uses the original after an error, then the existing placeholder if that fails', () => {
    render(<PostCard post={cbcPost} elId={0} />);
    const image = screen.getByRole('img');
    fireEvent.error(image);
    expect(image).toHaveAttribute('src', cbcPost.thumbnail);
    fireEvent.error(image);
    expect(image).toHaveAttribute('src', placeholderSrc);
  });

  test.each([
    null, '', 'not-a-url', candidate.replace('https:', 'http:'),
    candidate.replace('i.cbc.ca', 'i.cbc.ca.example.org'), candidate.replace('i.cbc.ca', 'www.cbc.ca'),
    candidate.replace('i.cbc.ca', 'user:pass@i.cbc.ca'), candidate.replace('i.cbc.ca', 'i.cbc.ca:8443'),
    candidate.replace('12345678-1234-1234-1234-123456789abc', 'example'), candidate.replace(',123456/', ',abc/'),
    candidate.replace('/full/max/0/', '/full/320/0/'), candidate.replace('default.jpg', 'default.png'),
    candidate.replace('?im=Crop%3B', ''), candidate.replace('?im=Crop%3B', '?im='),
    `${candidate}&extra=1`, `${candidate}&im=other`, `${candidate}#fragment`,
  ])('ignores an invalid candidate: %s', thumbnailCandidate => {
    render(<PostCard post={{ ...cbcPost, thumbnailCandidate }} elId={0} />);
    expect(screen.getByRole('img')).toHaveAttribute('src', cbcPost.thumbnail);
  });

  test.each([
    { url: 'https://cbc.ca.example.org/news/world/example-1.1234567' },
    { url: 'https://example.org/story', domain: 'cbc.ca' }, { url: 'https://www.cbc.ca/news/' },
    { url: 'https://user:pass@www.cbc.ca/news/world/example-1.1234567' },
    { url: 'https://www.cbc.ca:8443/news/world/example-1.1234567' },
    { thumbnail: post.thumbnail }, { thumbnail: 'https://external-preview.redd.it/example.jpg?width=321' },
    { thumbnail: null },
  ])('keeps existing behavior for an ineligible post: %j', change => {
    const changedPost = { ...cbcPost, ...change };
    render(<PostCard post={changedPost} elId={0} />);
    expect(screen.getByRole('img')).toHaveAttribute('src', changedPost.thumbnail || placeholderSrc);
  });

  test('restarts the source chain when a candidate changes or is removed', () => {
    const { rerender } = render(<PostCard post={cbcPost} elId={0} />);
    fireEvent.error(screen.getByRole('img'));
    expect(screen.getByRole('img')).toHaveAttribute('src', cbcPost.thumbnail);
    const nextCandidate = candidate.replace(',123456/', ',654321/');
    rerender(<PostCard post={{ ...cbcPost, thumbnailCandidate: nextCandidate }} elId={0} />);
    expect(screen.getByRole('img')).toHaveAttribute('src', nextCandidate);
    rerender(<PostCard post={{ ...cbcPost, thumbnailCandidate: null }} elId={0} />);
    expect(screen.getByRole('img')).toHaveAttribute('src', cbcPost.thumbnail);
    rerender(<PostCard post={cbcPost} elId={0} />);
    expect(screen.getByRole('img')).toHaveAttribute('src', candidate);
  });
});
