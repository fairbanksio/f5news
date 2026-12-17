const author = "did:plc:rgjellvwttc64uxvvssqdxjf";
const thumbPrefix = "https://cdn.bsky.app/img/feed_thumbnail/plain/" + author + "/";

const articlePath = value => {
  const url = URL.parse(value);
  if (!url || url.origin !== "https://www.sfgate.com" || url.username || url.password ||
      !/^\/(?:[a-z0-9-]+\/)+article\/[a-z0-9-]+-\d+\.php$/i.test(url.pathname)) return "";
  return url.pathname;
};

const clean = text => typeof text === "string" ? text.normalize("NFC").replace(/\s+/g, " ").trim() : "";

// SFGate's RSS has canonical links but no photos. Its own link cards use shortened URLs.
const stories = {
  url: "https://www.sfgate.com/rss/feed/Top-News-Stories-595.php",
  parse(xml) {
    const entries = [];
    for (const [, item] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
      const path = articlePath(item.match(/<link><!\[CDATA\[([^<]+?)\]\]><\/link>/)?.[1]);
      const id = item.match(/<guid[^>]*>article(\d+)<\/guid>/)?.[1];
      if (!id || !path.endsWith("-" + id + ".php")) continue;
      const title = clean(item.match(/<title><!\[CDATA\[([^<]+?)\]\]><\/title>/)?.[1]);
      const summary = clean(item.match(/<description><!\[CDATA\[\s*<p>([^<]+)<\/p>\s*\]\]><\/description>/)?.[1]);
      const date = Date.parse(item.match(/<pubDate>([^<]+)<\/pubDate>/)?.[1]);
      if (title && summary && Number.isFinite(date)) entries.push({ path, title, summary, date });
    }
    return entries;
  },
};

const cards = {
  url: "https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=sfgate.com&filter=posts_no_replies&limit=50",
  json: true,
  parse(body) {
    return JSON.parse(body).feed.filter(({ post, reason }) =>
      !reason && post?.author?.did === author && post.author.handle === "sfgate.com" &&
      post.embed?.$type === "app.bsky.embed.external#view");
  },
};

const findCover = async (path, load) => {
  const items = await load(stories);
  const story = items?.find(entry => entry.path === path);
  if (!story || items.filter(entry => entry.path === path ||
      (entry.title === story.title && entry.summary === story.summary)).length !== 1) return "";

  const matches = (await load(cards))?.filter(({ post }) => {
    const card = post.embed.external;
    return clean(card?.title) && clean(card.description) === story.summary &&
      Math.abs(Date.parse(post.record?.createdAt) - story.date) <= 48 * 60 * 60 * 1000;
  });
  if (matches?.length !== 1) return "";
  const { embed, record } = matches[0].post;
  const { thumb, uri, title } = embed.external;
  const cid = record.embed?.external?.thumb?.ref?.$link;
  if (typeof cid !== "string" || !/^b[a-z2-7]+$/.test(cid) || thumb !== thumbPrefix + cid) return "";
  if (articlePath(uri) === path) return thumb;
  if (typeof uri !== "string" || !/^https:\/\/bit\.ly\/[a-zA-Z0-9]+$/.test(uri)) return "";
  if (clean(title) === story.title) return thumb;

  // An edited headline needs proof of the exact destination. Never follow the redirect.
  if (record.embed.external.uri !== uri || items.some(entry => entry !== story && entry.summary === story.summary)) return "";
  const destination = await load({ url: uri, redirectOnly: true });
  return articlePath(destination) === path ? thumb : "";
};

module.exports = { articlePath, findCover };
