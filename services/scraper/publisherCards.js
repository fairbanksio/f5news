const washingtonPostPath = value => {
  const url = URL.parse(value);
  if (!url || !["https://www.washingtonpost.com", "https://washingtonpost.com"].includes(url.origin) ||
      url.username || url.password || !/^\/(?:[a-z0-9-]+\/)+\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]+\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const financialTimesPath = value => {
  const url = URL.parse(value);
  if (!url || url.origin !== "https://www.ft.com" || url.username || url.password ||
      !/^\/content\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/?$/i.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

// Bind the card and image to an original post by the publisher's verified account.
const authorFeed = (handle, did) => ({
  url: `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${handle}&limit=50&filter=posts_no_replies`,
  json: true,
  parse(body) {
    const cards = [];
    for (const item of JSON.parse(body).feed) {
      const post = item?.post;
      if (item?.reason || post?.author?.did !== did || post.author.handle !== handle ||
          !post.uri?.startsWith("at://" + did + "/app.bsky.feed.post/") ||
          post.record?.$type !== "app.bsky.feed.post" || post.record.reply ||
          post.record.embed?.$type !== "app.bsky.embed.external" || post.embed?.$type !== "app.bsky.embed.external#view") continue;
      const original = post.record.embed.external;
      const card = post.embed.external;
      const cid = original?.thumb?.ref?.$link;
      if (original?.thumb?.$type !== "blob" || typeof cid !== "string" || !/^b[a-z2-7]+$/.test(cid) ||
          card?.thumb !== `https://cdn.bsky.app/img/feed_thumbnail/plain/${did}/${cid}`) continue;
      cards.push({ original, card });
    }
    return cards;
  },
});

const washingtonPost = authorFeed("washingtonpost.com", "did:plc:k5nskatzhyxersjilvtnz4lh");
const financialTimes = authorFeed("financialtimes.com", "did:plc:5u54z2qgkq43dh2nzwzdbbhb");

const headline = value => typeof value === "string" ? value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() : "";
const matchesTitle = (title, cardTitle) => {
  const [a, b] = [headline(title), headline(cardTitle)].sort((left, right) => right.length - left.length);
  if (b.length < 30 || b.split(" ").length < 6) return false;
  if (a === b) return true;
  // A shared headline can add one leading word. Only the redirect proves identity.
  return a.slice(a.indexOf(" ") + 1) === b;
};

const findCover = async (articleUrl, title, load) => {
  const path = washingtonPostPath(articleUrl);
  if (path) {
    const cards = await load(washingtonPost);
    const images = new Set(cards?.filter(({ original, card }) =>
      washingtonPostPath(original.uri) === path && washingtonPostPath(card.uri) === path).map(({ card }) => card.thumb));
    return images.size === 1 ? [...images][0] : "";
  }

  const ftPath = financialTimesPath(articleUrl);
  if (!ftPath) return null;
  const cards = await load(financialTimes);
  const matches = cards?.filter(({ original, card }) =>
    typeof card.uri === "string" && /^https:\/\/ft\.trib\.al\/[a-zA-Z0-9]+$/.test(card.uri) &&
    original.uri === card.uri && matchesTitle(title, card.title));
  if (matches?.length !== 1) return "";
  const { uri, thumb } = matches[0].card;
  const destination = await load({ url: uri, redirectOnly: true });
  return financialTimesPath(destination) === ftPath && !URL.parse(destination).hash ? thumb : "";
};

module.exports = { findCover };
