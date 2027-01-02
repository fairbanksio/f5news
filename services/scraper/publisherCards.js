const washingtonPostPath = value => {
  const url = URL.parse(value);
  if (!url || !["https://www.washingtonpost.com", "https://washingtonpost.com"].includes(url.origin) ||
      url.username || url.password) return "";
  // The UUID is part of the article identity. Never collapse it into the slug.
  const path = url.pathname.replace(/\/$/, "");
  const dated = /^\/(?:[a-z0-9-]+\/)+\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]+(\/.*)?$/.exec(path);
  if (!dated || (dated[1] && !/^\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}_story\.html$/.test(dated[1]))) return "";
  return path;
};

const financialTimesPath = value => {
  const url = URL.parse(value);
  if (!url || url.origin !== "https://www.ft.com" || url.username || url.password ||
      !/^\/content\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/?$/i.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const reutersPath = value => {
  const url = URL.parse(value);
  if (!url || !["https://www.reuters.com", "https://reuters.com"].includes(url.origin) || url.username || url.password ||
      !/^\/(?:[a-z0-9-]+\/)+[a-z0-9-]+-\d{4}-\d{2}-\d{2}\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const bloombergPath = value => {
  const url = URL.parse(value);
  if (!url || url.origin !== "https://www.bloomberg.com" || url.username || url.password) return "";
  if (/^\/graphics\/\d{4}(?:-[a-z0-9]+)+\/?$/.test(url.pathname)) {
    if (url.hash || [...url.searchParams.keys()].some(key => !/^(?:taid|link_source|utm_\w+)$/.test(key))) return "";
  } else if (!/^\/news\/articles\/\d{4}-\d{2}-\d{2}\/[a-z0-9-]+\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const usaTodayPath = value => {
  const url = URL.parse(value);
  if (!url || url.origin !== "https://www.usatoday.com" || url.username || url.password ||
      !/^\/story\/(?:[a-z0-9-]+\/)+\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]+\/\d+\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const americanProgressPath = value => {
  const url = URL.parse(value);
  if (url?.origin !== "https://www.americanprogress.org" || url.username || url.password ||
      !/^\/article\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const mcClatchyNewsPath = origin => value => {
  const url = URL.parse(value);
  if (!url || url.origin !== origin || url.username || url.password ||
      !/^\/news\/(?:[a-z0-9-]+\/)*article\d+\.html$/.test(url.pathname)) return "";
  return url.pathname;
};

const alPoliticsPath = value => {
  const url = URL.parse(value);
  if (!url || !["https://www.al.com", "https://al.com"].includes(url.origin) || url.username || url.password || url.hash ||
      !/^\/politics\/\d{4}\/\d{2}\/[a-z0-9-]+\.html$/.test(url.pathname)) return "";
  return url.pathname;
};

const timesUSPath = value => {
  const url = URL.parse(value);
  if (url?.origin !== "https://www.thetimes.com" || url.username || url.password ||
      (url.hash && !/^#Echobox=\d+$/.test(url.hash)) ||
      [...url.searchParams.keys()].some(key => !key.startsWith("utm_")) ||
      !/^\/us\/american-politics\/article\/[a-z0-9]+(?:-[a-z0-9]+)*-[a-z0-9]{9}\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const timesOfIsraelPath = value => {
  const url = URL.parse(value);
  if (url?.origin !== "https://www.timesofisrael.com" || url.username || url.password ||
      !/^\/[a-z0-9]+(?:-[a-z0-9]+)+\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const singleImageCard = ({ record, embed }, did, matchesLink) => {
  if (record.embed?.$type !== "app.bsky.embed.images" || embed?.$type !== "app.bsky.embed.images#view" ||
      record.embed.images?.length !== 1 || embed.images?.length !== 1 || typeof record.text !== "string") return null;
  const image = record.embed.images[0]?.image;
  const cid = image?.ref?.$link;
  const fullsize = embed.images[0]?.fullsize;
  if (image?.$type !== "blob" || typeof cid !== "string" || !/^b[a-z2-7]+$/.test(cid) ||
      fullsize !== `https://cdn.bsky.app/img/feed_fullsize/plain/${did}/${cid}`) return null;
  if (!Array.isArray(record.facets)) return null;
  const links = record.facets.filter(f => f?.features?.some(x => x?.$type === "app.bsky.richtext.facet#link"));
  if (links.length !== 1 || links[0].features.length !== 1) return null;
  const { uri } = links[0].features[0];
  const { byteStart, byteEnd } = links[0].index || {};
  const text = Buffer.from(record.text);
  if (typeof uri !== "string" || !Number.isInteger(byteStart) || !Number.isInteger(byteEnd) ||
      byteStart < 0 || byteEnd <= byteStart || byteEnd > text.length ||
      !matchesLink(uri, text.subarray(byteStart, byteEnd).toString())) return null;
  return { uri, fullsize, text: record.text };
};

const alImageCard = (post, did) => singleImageCard(post, did, (uri, label) =>
  /^https:\/\/mrf\.lu\/[a-zA-Z0-9_-]+$/.test(uri) && label === uri);

const timesOfIsraelCard = (post, did) => singleImageCard(post, did, (uri, label) => {
  if (!timesOfIsraelPath(uri)) return false;
  // Bluesky shortens the displayed link but keeps the complete destination in the facet.
  const display = uri.slice("https://".length);
  return label === uri || label === display ||
    (/^www\.timesofisrael\.com\/[a-z0-9-]+\.\.\.$/.test(label) && display.startsWith(label.slice(0, -3)));
});

// Bind the card and image to an original post by the publisher's verified account.
const authorFeed = (handle, did, parseImage) => ({
  url: `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${handle}&limit=50&filter=posts_no_replies`,
  json: true,
  parse(body) {
    const cards = [];
    for (const item of JSON.parse(body).feed) {
      const post = item?.post;
      if (item?.reason || post?.author?.did !== did || post.author.handle !== handle ||
          !post.uri?.startsWith("at://" + did + "/app.bsky.feed.post/") ||
          post.record?.$type !== "app.bsky.feed.post" || post.record.reply) continue;
      if (parseImage) {
        const image = parseImage(post, did);
        if (image) cards.push(image);
        continue;
      }
      if (post.record.embed?.$type !== "app.bsky.embed.external" || post.embed?.$type !== "app.bsky.embed.external#view") continue;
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

const alPolitics = authorFeed("al.com", "did:plc:efaygq5wmdltls3erhg57gyp", alImageCard);
const timesUS = authorFeed("thetimes.com", "did:plc:klknudxgybzgrr4nkyjm2owg", (post, did) =>
  singleImageCard(post, did, (uri, label) => {
    const display = uri.slice("https://".length);
    return label === uri || label === display ||
      (label.startsWith("www.thetimes.com/us/") && label.endsWith("...") && display.startsWith(label.slice(0, -3)));
  }));
const timesOfIsrael = authorFeed("timesofisrael.com", "did:plc:pcqzb7h2f5f3hyxvjuphjvdm", timesOfIsraelCard);
const washingtonPost = authorFeed("washingtonpost.com", "did:plc:k5nskatzhyxersjilvtnz4lh");
const financialTimes = authorFeed("financialtimes.com", "did:plc:5u54z2qgkq43dh2nzwzdbbhb");
const bloomberg = authorFeed("bloomberg.com", "did:plc:uewxgchsjy4kmtu7dcxa77us");
const miamiHerald = authorFeed("miamiherald.com", "did:plc:7blh5fitc6pgieykmlugwtxo");
const sacBee = authorFeed("sacbee.com", "did:plc:ljuh3omrnp3oep7ibvgdrvli");
const americanProgress = authorFeed("americanprogress.bsky.social", "did:plc:tmnddtemeiacznaj74xm72tq");

const associatedPress = authorFeed("apnews.com", "did:plc:a67zdrt4nl2tv2qojpngogbq");
const bitly = /^https:\/\/bit\.ly\/[a-zA-Z0-9]+$/;
const shortLinkFeeds = [
  { articlePath: americanProgressPath, feed: americanProgress, shortLink: /^https:\/\/ampr\.gs\/[a-zA-Z0-9]+$/ },
  { articlePath: bloombergPath, feed: bloomberg, shortLink: /^https:\/\/bloom\.bg\/[a-zA-Z0-9]+$/ },
  { articlePath: usaTodayPath, feed: authorFeed("usatoday.com", "did:plc:2h5oj7dfciesiknuazc3s3mo"), shortLink: bitly },
  { articlePath: mcClatchyNewsPath("https://www.miamiherald.com"), feed: miamiHerald, shortLink: bitly },
  { articlePath: mcClatchyNewsPath("https://www.sacbee.com"), feed: sacBee, shortLink: bitly },
  { articlePath: financialTimesPath, feed: financialTimes, shortLink: /^https:\/\/ft\.trib\.al\/[a-zA-Z0-9]+$/ },
  { articlePath: reutersPath, feed: authorFeed("reuters.com", "did:plc:jbvnehrrdqoulco4rf5gxg5r"), shortLink: /^https:\/\/reut\.rs\/[a-zA-Z0-9]+$/ },
];

const headline = value => typeof value === "string" ? value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() : "";
// A revised Bloomberg headline can replace a short phrase. Only the redirect proves identity.
const revisedBloombergTitle = (left, right) => {
  const a = left.split(" ");
  const b = right.split(" ");
  let start = 0;
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++;
  let end = 0;
  while (start + end < Math.min(a.length, b.length) && a.at(-end - 1) === b.at(-end - 1)) end++;
  const shared = start + end;
  return start >= 3 && end >= 3 && shared >= 8 &&
    Math.min(a.length, b.length) > shared && Math.max(a.length, b.length) <= shared + 2;
};

const matchesTitle = (title, cardTitle, feed) => {
  const [a, b] = [headline(title), headline(cardTitle)].sort((left, right) => right.length - left.length);
  if (b.length < 30) return false;
  const words = b.split(" ").length;
  if (a === b) return words >= (feed === financialTimes ? 5 : 6);
  if (words < 6 || feed === americanProgress || feed === sacBee) return false;
  if (feed === bloomberg && revisedBloombergTitle(a, b)) return true;
  // A shared headline can add one leading word. Only the redirect proves identity.
  return a.slice(a.indexOf(" ") + 1) === b;
};

const wireTitle = value => typeof value === "string" ? value.normalize("NFC").replaceAll("’", "'").trim() : "";

const isWireImage = image => typeof image === "string" &&
  /^https:\/\/storage\.googleapis\.com\/media\.mwcradio\.com\/mimesis\/\d{4}-\d{2}\/\d{2}\/\d{4}-\d{2}-\d{2}T\d{6}Z_\d+_LYNX[A-Z0-9]+_RTROPTP_\d+_[A-Z0-9_-]+\.JPG$/.test(image);

const hasWireTimestamp = post => {
  const image = post.meta?._thumbnail_url;
  return isWireImage(image) && image.includes("/" + post.date_gmt.replaceAll(":", "") + "Z_");
};

const compactSlug = words => words.filter(word =>
  !["a", "an", "as", "at", "for", "in", "of", "the", "to"].includes(word)).join("-");

// Fold accents for ASCII permalinks only. Keep the original characters for headline comparisons.
const wireWords = text => text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")
  .replaceAll("'", "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const WZUU_REUTERS_AUTHOR = 1794118;
const wireClauseEndings = title => {
  const clauses = title.split(",");
  if (clauses.length !== 2) return "";
  const endings = clauses.map(clause => wireWords(clause).slice(-2));
  if (endings.some(pair => pair.length !== 2 || pair.some(word => word.length < 4))) return "";
  return endings.map(pair => pair.join(" ")).join(",");
};

const updatedReutersCover = async (slug, date, title, words, load, retryMissing) => {
  const original = slug.split("-");
  const summary = title.length > 180 || /[^ -~]/.test(title);
  const shared = [...new Set(original.filter(word => word.length >= 5 && words.includes(word)))];
  // Both headlines can drop a possessive from the original subject. Require the exact dated slug.
  if (shared.length === 1 && !summary && original.length >= 8 && words.length >= 10 &&
      words[0].length >= 4 && original[0] === words[0] + "s") {
    return wirePostCover(slug, date, load, "slug=" + slug, (headline, _, post) => {
      const terms = wireWords(headline.replace(/(?:&#8217;|')s\b/g, ""));
      return terms[0] === words[0] && original.slice(1).every(word => terms.includes(word)) &&
        terms.slice(-3).join("-") === original.slice(-3).join("-") &&
        new Set(words.filter(word => word.length >= 2 && terms.includes(word))).size >= 4 &&
        hasWireTimestamp(post);
    });
  }
  // A rewrite can retain only the subject. Check both original slug spellings in one lookup.
  if (shared.length < 2 && !summary && original.length >= 8 && words.length >= 10 &&
      original[0].length >= 4 && original[0] === words[0] && !original.includes("the")) {
    const withArticle = original.toSpliced(-2, 0, "the").join("-");
    return wirePostCover(slug, date, load, "slug=" + slug + "," + withArticle, headline => headline === title);
  }
  if (original.length < 6 || shared.length < 2) return "";
  // A wire update can move the speaker from the end of the headline to the front.
  const speaker = !summary && /^(.+), says ([a-z]+(?: [a-z]+){0,3})$/i.exec(title);
  const reordered = speaker && slug.startsWith(wireWords(speaker[2]).join("-") + "-says-");
  const changedLead = !summary && !reordered && original[0] !== words[0];
  const endings = changedLead && wireClauseEndings(title);
  if (changedLead && (original.length < 8 || !endings)) return "";
  if (!reordered && words.filter(word => word.length >= 4 && !original.includes(word)).length < 2) return "";

  // A long Reuters URL can end one word before the partner permalink.
  const tail = original.slice(-2);
  const truncated = !summary && !changedLead && !reordered && slug.length >= 70 &&
    tail.every(word => word.length >= 5) && words.some((word, i) => word === tail[0] && words[i + 1] === tail[1]);
  let query = reordered ? "slug=" + slug : "search=" + encodeURIComponent(title);
  // Vary a long search on an existing blank-cover retry. Still require the full revised headline.
  const retryLongTitle = retryMissing && !reordered && words.length >= 10;
  if (summary || changedLead || truncated || retryLongTitle) {
    const terms = truncated ? tail : shared.slice(0, 2);
    const published = Date.parse(date);
    if (!Number.isFinite(published)) return "";
    const midnight = offset => new Date(published + offset * 86400000).toISOString().slice(0, 19);
    query = "search=" + encodeURIComponent(terms.join(" ")) + "&after=" + midnight(-1) + "&before=" + midnight(1);
  }
  return wirePostCover(slug, date, load, query, (headline, partnerSlug, post) => {
    if (reordered) return headline.toLowerCase() === (speaker[2] + " says " + speaker[1]).toLowerCase();
    if (changedLead) {
      // The full dated permalink must match even when both wire headlines have changed.
      const terms = wireWords(headline);
      return wireClauseEndings(headline) === endings && shared.slice(0, 2).every(word => terms.includes(word)) &&
        hasWireTimestamp(post);
    }
    return summary ? wireWords(headline).join("-") === partnerSlug : headline === title;
  }, {
    allowTruncation: truncated,
    allowOmittedFrom: !summary && !changedLead && !reordered && !original.includes("from"),
  });
};

const wirePostCover = async (slug, date, load, query, matchesHeadline, { allowTruncation, allowOmittedFrom } = {}) => {
  const posts = await load({
    url: "https://wzuu.com/wp-json/wp/v2/posts?" + query + "&per_page=2",
    json: true, parse: JSON.parse,
  });
  if (!Array.isArray(posts)) return "";
  const exactSlugs = query.startsWith("slug=") ? query.slice(5).split(",") : null;
  const matches = posts.filter(post => {
    if (post?.status !== "publish" || post.type !== "post" || post.author !== WZUU_REUTERS_AUTHOR ||
        !/^(?:<p>By [^<]{1,150}<\/p>\s*)?<p>[^<]{0,150}\(Reuters\)/.test(post.content?.rendered) ||
        typeof post.date_gmt !== "string" || !post.date_gmt.startsWith(date + "T") ||
        typeof post.slug !== "string" || !/^[a-z0-9-]+$/.test(post.slug)) return false;
    if (exactSlugs) {
      if (!exactSlugs.includes(post.slug)) return false;
    } else if (post.slug !== slug) {
      const compact = compactSlug(post.slug.split("-"));
      // Reuters can omit an interior "from" in its original URL even after the headline changes.
      const omittedFrom = allowOmittedFrom && compact.replace("-from-", "-") === slug;
      if (compact !== slug && !omittedFrom && !(allowTruncation && compact.replace(/-[a-z0-9]+$/, "") === slug)) return false;
    }
    if (!matchesHeadline(wireTitle(post.title?.rendered), post.slug, post)) return false;
    const published = Date.parse(post.date_gmt + "Z");
    if (!Number.isFinite(published)) return false;
    const local = new Date(published).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    return typeof post.date === "string" && post.date.startsWith(local + "T") &&
      post.link === "https://wzuu.com/" + local.replaceAll("-", "/") + "/" + post.slug + "/";
  });
  const image = matches.length === 1 && matches[0].meta?._thumbnail_url;
  return isWireImage(image) ? image : "";
};

const syndicatedReutersCover = async (path, title, load, retryMissing) => {
  const [, slug, date] = path.split("/").pop().match(/^([a-z0-9-]+)-(\d{4}-\d{2}-\d{2})$/) || [];
  const text = wireTitle(title);
  if (!slug || slug.length < 40 || text.length > 300 || !/^[ -~\p{L}\p{M}\p{P}\p{Zs}]+$/u.test(text)) return "";
  const words = wireWords(text);
  if (words.length < 6) return "";
  // Reuters omits some connecting words and truncates long slugs. Require the complete partner headline.
  const full = words.join("-");
  const compact = compactSlug(words);
  // Some long URLs omit the attribution, and a shared title can end in a stray separator.
  if (slug.length >= 70 && full === slug + "-sources-say" && /, sources say(?: -)?$/.test(text)) {
    return wirePostCover(full, date, load, "slug=" + full, (headline, _, post) =>
      headline === text.replace(/ -$/, "") && hasWireTimestamp(post));
  }
  // Reuters can omit "on" in the URL. Require the full partner slug and headline.
  const omittedOn = full !== slug && full.replace("-on-", "-") === slug;
  // Long Reuters URLs can drop two final words. Look up the complete partner slug and headline.
  const missingTail = slug.length >= 70 && words.slice(-2).every(word => word.length >= 5) &&
    compactSlug(words.slice(0, -2)) === slug;
  if ((omittedOn || missingTail || (retryMissing && (full === slug || compact === slug))) && /^[ -~]+$/.test(text)) {
    // WordPress renders typographic double quotes as numeric entities.
    return wirePostCover(full, date, load, "slug=" + full, headline => headline.replace(/&#822[01];/g, '"') === text);
  }
  const matchesSlug = [full, compact].some(value => value === slug ||
    (slug.length >= 70 && value.slice(0, value.lastIndexOf("-")) === slug));
  if (!matchesSlug && compactSlug(words.filter(word => word !== "from")) !== slug) {
    return updatedReutersCover(slug, date, text, words, load, retryMissing);
  }

  const url = "https://wzuu.com/" + date.replaceAll("-", "/") + "/" + full + "/";
  const story = await load({
    url, html: true,
    parse(html) {
      const scripts = [...html.matchAll(/<script\s+type="application\/ld\+json">([^<]+)<\/script>/gi)];
      if (scripts.length !== 1) return null;
      const item = JSON.parse(scripts[0][1]);
      const published = Date.parse(item?.datePublished);
      if (item?.["@type"] !== "NewsArticle" || item.author?.length !== 1 || item.author[0]?.name !== "Thomson Reuters" ||
          !Array.isArray(item.image) || item.image.length !== 1 || !Number.isFinite(published) ||
          new Date(published).toISOString().slice(0, 10) !== date) return null;
      const image = item.image[0];
      if (!isWireImage(image) ||
          !html.includes('<meta property="og:url" content="' + url + '"') ||
          !html.includes('<meta property="og:image" content="' + image + '"')) return null;
      return { title: wireTitle(item.headline), image };
    },
  });
  return story?.title === text ? story.image : "";
};

const isUsNewsWorld = value => {
  const url = URL.parse(value);
  return url?.hostname === "www.usnews.com" && url.pathname.startsWith("/news/world/articles/");
};

// Use the syndicator's photo only for a complete, dated Reuters headline match.
const usNewsWorldCover = (articleUrl, title, load) => {
  const [, date, slug] = /^https:\/\/www\.usnews\.com\/news\/world\/articles\/(\d{4}-\d{2}-\d{2})\/([a-z0-9-]{40,})\/?$/.exec(articleUrl) || [];
  const text = wireTitle(title);
  if (!slug || text.length > 300 || !/^[ -~]+$/.test(text)) return "";
  const words = wireWords(text);
  if (words.length < 6 || words.join("-") !== slug) return "";
  return wirePostCover(slug, date, load, "slug=" + slug, (headline, _, post) => {
    return headline.toLowerCase() === text.toLowerCase() && hasWireTimestamp(post);
  });
};

const findCover = async (articleUrl, title, load, canCheckRedirects = () => true, retryMissing = false) => {
  if (isUsNewsWorld(articleUrl)) return usNewsWorldCover(articleUrl, title, load);

  const timesPath = timesUSPath(articleUrl);
  if (timesPath) {
    const cards = await load(timesUS);
    const matches = cards?.filter(card => timesUSPath(card.uri) === timesPath);
    if (matches?.length !== 1) return "";
    const photo = matches[0].fullsize;
    return cards.some(card => card !== matches[0] && card.fullsize === photo) ? "" : photo;
  }

  if (/^https?:\/\/(?:www\.)?timesofisrael\.com\//i.test(articleUrl)) {
    // Unsupported pages and misses must not fall through to the blocked article host.
    const israelPath = timesOfIsraelPath(articleUrl);
    if (!israelPath) return "";
    const cards = await load(timesOfIsrael);
    const images = new Set(cards?.filter(card => timesOfIsraelPath(card.uri) === israelPath).map(card => card.fullsize));
    return images.size === 1 ? [...images][0] : "";
  }

  let path = washingtonPostPath(articleUrl);
  if (URL.parse(articleUrl)?.hostname === "wapo.st") {
    if (!/^https:\/\/wapo\.st\/[a-zA-Z0-9]+$/.test(articleUrl)) return "";
    // Use the redirect only for article identity. Never fetch the destination.
    const destination = await load({ url: articleUrl, redirectOnly: true });
    path = washingtonPostPath(destination);
    if (!path || URL.parse(destination).hash) return "";
  }
  if (path) {
    const cards = await load(washingtonPost);
    const images = new Set(cards?.filter(({ original, card }) =>
      washingtonPostPath(original.uri) === path && washingtonPostPath(card.uri) === path).map(({ card }) => card.thumb));
    return images.size === 1 ? [...images][0] : "";
  }

  // Malformed story links must not fall through to a direct article request.
  if (/^https:\/\/(?:www\.)?washingtonpost\.com\/[^?#]*_story\./i.test(articleUrl)) return "";

  const alPath = alPoliticsPath(articleUrl);
  if (alPath) {
    // Use shared words to choose one link. Require its redirect to match the exact article.
    const words = new Set(alPath.split("/").pop().slice(0, -5).split("-").filter(w => w.length >= 5 && w !== "alabama"));
    if (words.size < 2) return "";
    const cards = await load(alPolitics);
    const ranked = cards?.map(card => {
      const tokens = new Set(headline(card.text).split(" "));
      return { card, score: [...words].filter(w => tokens.has(w)).length };
    }).sort((a, b) => b.score - a.score);
    if (!ranked?.length || ranked[0].score < 2 || ranked[0].score === ranked[1]?.score) return "";
    const { uri, fullsize } = ranked[0].card;
    const destination = await load({ url: uri, redirectOnly: true });
    return alPoliticsPath(destination) === alPath ? fullsize : "";
  }

  for (const source of shortLinkFeeds) {
    const article = source.articlePath(articleUrl);
    if (article) return shortLinkCover(article, title, load, source, canCheckRedirects, retryMissing);
  }
  if (/^https?:\/\/www\.bloomberg\.com\/graphics\//i.test(articleUrl)) return "";
  return null;
};

// Graphics can have a different social headline. Use shared terms only to select a redirect to verify.
const matchesGraphic = (article, title, cardTitle) => {
  const slug = new Set(article.split("/").at(-1).split("-").slice(1));
  const post = new Set(headline(title).split(" "));
  const terms = [...new Set(headline(cardTitle).split(" "))].filter(word => word.length >= 5);
  const shared = terms.filter(word => post.has(word));
  return shared.length >= 2 && shared.some(word => slug.has(word)) && terms.filter(word => slug.has(word)).length >= 2;
};

// Bloomberg can share a photo across editions. Only the primary card's redirect proves the story.
const sharedBloombergPhoto = (match, others, article, title, shortLink) => {
  if (others.length !== 1 || match.original.title !== match.card.title ||
      headline(match.card.title) !== headline(title) ||
      headline(title).replaceAll(" ", "-") !== article.split("/").at(-1)) return false;
  const { original, card } = others[0];
  if (typeof card.uri !== "string" || !shortLink.test(card.uri) || original.uri !== card.uri ||
      typeof card.title !== "string" || original.title !== card.title) return false;

  // Require three common capitalized words, including a spelling that differs only by accents.
  const names = text => new Set(text.normalize("NFC").match(/(?<!\p{L})\p{Lu}\p{Ll}{3,}(?!\p{L})/gu));
  const primary = names(match.card.title);
  const shared = new Set();
  let accented = false;
  for (const word of names(card.title)) {
    const folded = word.normalize("NFD").replace(/\p{M}/gu, "");
    if (!primary.has(folded)) continue;
    shared.add(folded);
    if (word !== folded) accented = true;
  }
  return accented && shared.size >= 3;
};

const shortLinkCover = async (article, title, load, { articlePath, feed, shortLink }, canCheckRedirects, retryMissing) => {
  const cards = await load(feed);
  const graphic = feed === bloomberg && article.startsWith("/graphics/");
  const requireSameTitle = graphic || [associatedPress, americanProgress, sacBee].includes(feed);
  const matches = cards?.filter(({ original, card }) =>
    typeof card.uri === "string" && shortLink.test(card.uri) &&
    original.uri === card.uri && (!requireSameTitle || original.title === card.title) &&
    (matchesTitle(title, card.title, feed) || (graphic && matchesGraphic(article, title, card.title))));
  let match = matches?.length === 1 ? matches[0] : null;
  if (articlePath === reutersPath && matches?.length === 0) {
    // The original headline can survive in the slug. Verify only the newest matching post's destination.
    const slug = article.split("/").pop().replace(/-\d{4}-\d{2}-\d{2}$/, "");
    if (slug.length >= 40 && slug.split("-").length >= 6) {
      match = cards.find(({ original, card }) => shortLink.test(card.uri) && original.uri === card.uri &&
        original.title === card.title && wireWords(wireTitle(card.title)).join("-") === slug);
    }
    if (!match || !canCheckRedirects(match.card.uri)) return syndicatedReutersCover(article, title, load, retryMissing);
  }
  if (!match) return "";
  const { uri, thumb } = match.card;
  if (articlePath === reutersPath || [bloomberg, associatedPress, miamiHerald, americanProgress, sacBee].includes(feed)) {
    const others = cards.filter(({ card }) => card.thumb === thumb && card.uri !== uri);
    if (others.length && (graphic || feed !== bloomberg || !sharedBloombergPhoto(match, others, article, title, shortLink))) return "";
  }
  let destination = await load({ url: uri, redirectOnly: true });
  if (articlePath === reutersPath && match.original.title === match.card.title && /^https:\/\/trib\.al\/[a-zA-Z0-9]+$/.test(destination)) {
    destination = await load({ url: destination, redirectOnly: true });
  }
  return articlePath(destination) === article && !URL.parse(destination).hash ? thumb : "";
};

const apCover = (article, title, load, articlePath) =>
  shortLinkCover(article, title, load, { articlePath, feed: associatedPress, shortLink: bitly });

module.exports = { findCover, apCover, isUsNewsWorld };
