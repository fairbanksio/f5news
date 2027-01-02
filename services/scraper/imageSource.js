const dns = require("dns").promises;
const { errorFields, sanitizeImageFailure } = require("./telemetry");
const http = require("http");
const https = require("https");
const childProcess = require("node:child_process");
const net = require("net");
const fetch = require("./publisherFetch");
const { normalizeFetch } = require("./fetchInterop");
const sfgate = require("./sfgateCovers");
const publisherCards = require("./publisherCards");

const DEFAULT_MAX_BYTES = 512 * 1024;
const DEFAULT_TIMEOUT_MS = 3000;
const DEFAULT_MAX_REDIRECTS = 3;
const DEFAULT_MAX_TRANSIENT_RETRIES = 1;
const DEFAULT_ARTICLE_HEADERS = {
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Cache-Control": "no-cache",
  Pragma: "no-cache",
  "Upgrade-Insecure-Requests": "1",
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
};

const F5_USER_AGENT = "F5News/1.0 (+https://f5.news)";
const GUARDIAN_ARTICLE_HEADERS = {
  ...DEFAULT_ARTICLE_HEADERS,
  "User-Agent": F5_USER_AGENT,
};

const MFP_ARTICLE_HEADERS = {
  Accept: "text/html",
  "User-Agent": F5_USER_AGENT,
};
const PUBLISHER_ARTICLE_HEADERS = new Map([
  ["theguardian.com", GUARDIAN_ARTICLE_HEADERS],
  ["www.theguardian.com", GUARDIAN_ARTICLE_HEADERS],
  ["mississippifreepress.org", MFP_ARTICLE_HEADERS],
  ["www.mississippifreepress.org", MFP_ARTICLE_HEADERS],
]);

const CNN_ARTICLE_HOSTS = new Set(["cnn.com", "www.cnn.com", "edition.cnn.com"]);

const TRANSIENT_RESPONSE_STATUSES = new Set([403, 429, 500, 502, 503, 504]);

const canRetryTransientFailure = (retryCount, maxRetries) =>
  retryCount < maxRetries;

const REDDIT_LINK_PLACEHOLDER = /^https?:\/\/(?:www\.)?redditstatic\.com\/shreddit\/assets\/link-post-fallback\.svg(?:[?#].*)?$/i;

const hasUsableThumbnail = (thumbnail) => {
  return (
    typeof thumbnail === "string" &&
    thumbnail.length > 0 &&
    !REDDIT_LINK_PLACEHOLDER.test(thumbnail) &&
    !["default", "self", "spoiler", "nsfw", "image"].includes(thumbnail) &&
    /^https?:\/\//.test(thumbnail)
  );
};

const imageUrlWidth = (url) => {
  try {
    const widths = new URL(url.replace(/amp;/g, "")).searchParams.getAll("width");
    const width = widths.length === 1 && /^[1-9]\d*$/.test(widths[0]) ? Number(widths[0]) : null;
    return Number.isSafeInteger(width) ? width : null;
  } catch {
    return null;
  }
};

const SMALL_THUMBNAIL_PATTERN = "^https?://(?![^#]*[?&]width=[^#]*[?&]width=)(?:(?:[a-z0-9-]+\\.)?thumbs\\.redditmedia\\.com/[^#]*|[^#]*[?&]width=(?:[1-9]|[1-9][0-9]|[12][0-9]{2}|3[01][0-9]|320)(?:&[^#]*)?)$";

const NBC_NY_TILE = /^https:\/\/media\.nbcnewyork\.com\/\d{4}\/\d{2}\/Tile-NBC-New-York\.png(?:[?#].*)?$/i;

const WHMI_FOX_ARTICLE = /^https:\/\/(?:www\.)?whmi\.com\/news\/fox\/([a-z0-9]+(?:-[a-z0-9]+)+)\/?(?:[?#].*)?$/;
const VAN_HOLLEN_VIDEO = /^https:\/\/www\.vanhollen\.senate\.gov\/news\/videos\/watch\/[a-z0-9-]+\/?$/;
const VAN_HOLLEN_LOGO = /^https:\/\/www\.vanhollen\.senate\.gov\/assets\/images\/sharelogo\.jpg(?:[?#].*)?$/i;
const GENERIC_COVERS = [
  { article: VAN_HOLLEN_VIDEO, image: VAN_HOLLEN_LOGO },
  { article: /^https:\/\/mnews\.sbs\.co\.kr\/english\/article\.do\?newsId=N\d{10}(?:#.*)?$/,
    image: /^https:\/\/img\.sbs\.co\.kr\/news\/logo\/sbsnews_cover\.png(?:[?#].*)?$/ },
  { article: /^https:\/\/(?:(?:www|edition)\.)?cnn\.com\//i,
    image: /^https:\/\/media\.cnn\.com\/api\/v1\/images\/stellar\/prod\/150325082132-social-gfx-breaking-news\.jpg(?:[?#].*)?$/i },
  { article: /^https:\/\/(?:www\.)?nbcnewyork\.com\/(?:[a-z0-9-]+\/)+\d+\/?(?:[?#].*)?$/i, image: NBC_NY_TILE },
  { article: /^https:\/\/www\.newsday\.com\/news\/(?:[a-z0-9-]+\/)*[a-z0-9-]+-[a-z0-9]+\/?(?:[?#].*)?$/i,
    image: /^https:\/\/assets\.projects\.newsday\.com\/logos\/nd-fb-share-logo-600x315\.jpg(?:[?#].*)?$/i },
  { article: WHMI_FOX_ARTICLE, image: /^https:\/\/(?:www\.)?whmi\.com\/img\/whmilogo-og\.png(?:[?#].*)?$/i },
  { article: /^https:\/\/www\.ynetnews\.com\/article\/[a-z0-9-]+(?:[?#].*)?$/i,
    image: /^https:\/\/ynet-pic1\.yit\.co\.il\/picserver6\/wcm_upload\/\d{4}\/\d{2}\/\d{2}\/[\w-]+\/global_defalt\.png(?:[?#].*)?$/i },
  { article: /^https:\/\/beyer\.house\.gov\/news\/documentsingle\.aspx\?DocumentID=\d+(?:[&#].*)?$/i,
    image: /^https:\/\/beyer\.house\.gov\/images\/(?:facebook-meta\.jpg|seal\.png)(?:[?#].*)?$/i },
];

const isGenericCover = (thumbnail, url) => GENERIC_COVERS.some(({ article, image }) =>
  image.test(thumbnail) && (url === undefined || article.test(url)));

const whmiFoxUrl = value => {
  const slug = WHMI_FOX_ARTICLE.exec(value)?.[1];
  return slug ? "https://www.foxnews.com/us/" + slug : "";
};

const isSmallRedditThumbnail = (url) => {
  if (!hasUsableThumbnail(url)) return false;
  try {
    const parsed = new URL(url.replace(/amp;/g, ""));
    const width = imageUrlWidth(url);
    if (parsed.searchParams.has("width")) return width !== null && width <= 320;
    return /(^|\.)thumbs\.redditmedia\.com$/.test(parsed.hostname);
  } catch {
    return false;
  }
};

const isPublisherUrl = (value, { httpsOnly = false } = {}) => {
  try {
    const url = new URL(value);
    const allowedProtocol = httpsOnly ? url.protocol === "https:" && !url.port : ["http:", "https:"].includes(url.protocol);
    return allowedProtocol && !url.username && !url.password &&
      !/(^|\.)(reddit\.com|redd\.it|redditmedia\.com|redditstatic\.com)\.?$/.test(url.hostname);
  } catch {
    return false;
  }
};

const isPrivateIPv4 = (address) => {
  const parts = address.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => Number.isNaN(part))) {
    return true;
  }

  const [first, second, third] = parts;

  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 192 && second === 0 && (third === 0 || third === 2)) ||
    (first === 198 && (second === 18 || second === 19)) ||
    first >= 224
  );
};

const isPrivateIPv6 = (address) => {
  const normalized = address.toLowerCase();

  if (
    normalized === "::" ||
    normalized === "::1" ||
    normalized.startsWith("fe80:") ||
    normalized.startsWith("fc") ||
    normalized.startsWith("fd")
  ) {
    return true;
  }

  if (normalized.startsWith("::ffff:")) {
    return isPrivateIPv4(normalized.replace("::ffff:", ""));
  }

  return false;
};

const isPublicAddress = (address) => {
  const version = net.isIP(address);

  if (version === 4) {
    return !isPrivateIPv4(address);
  }

  if (version === 6) {
    return !isPrivateIPv6(address);
  }

  return false;
};

const isSafeHttpUrl = async (url, options = {}) => {
  const resolveHostname = options.resolveHostname || dns.lookup;
  let parsed;

  try {
    parsed = new URL(url);
  } catch (error) {
    return false;
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    return false;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    return false;
  }

  if (net.isIP(hostname)) {
    return isPublicAddress(hostname);
  }

  try {
    const results = await resolveHostname(hostname, { all: true });
    const addresses = Array.isArray(results) ? results : [results];

    return (
      addresses.length > 0 &&
      addresses.every((result) => isPublicAddress(result.address))
    );
  } catch (error) {
    return false;
  }
};

const selectPublicAddress = (addresses) => {
  const publicAddresses = addresses.filter((result) =>
    isPublicAddress(result.address)
  );

  return (
    publicAddresses.find((result) => result.family === 4) ||
    publicAddresses[0] ||
    null
  );
};

const makeSafeLookup = (resolveHostname) => {
  return (hostname, options, callback) => {
    Promise.resolve(resolveHostname(hostname, { all: true }))
      .then((results) => {
        const addresses = Array.isArray(results) ? results : [results];
        const selected = selectPublicAddress(addresses);

        if (!selected) {
          callback(new Error("Blocked private article metadata address"));
          return;
        }

        const family = selected.family || net.isIP(selected.address);
        if (options && options.all) {
          callback(null, [{ address: selected.address, family }]);
          return;
        }

        callback(null, selected.address, family);
      })
      .catch((error) => callback(error));
  };
};

const makeSafeAgent = (resolveHostname, { cnnArticle = false } = {}) => {
  const lookup = makeSafeLookup(resolveHostname);
  const httpAgent = new http.Agent({ lookup });
  const httpsAgent = new https.Agent({ lookup });
  let cnnAgent;

  return (parsedUrl) => {
    if (parsedUrl.protocol === "http:") return httpAgent;
    if (cnnArticle && CNN_ARTICLE_HOSTS.has(parsedUrl.hostname)) {
      // CNN denied HTTP/1.1 requests that omitted ALPN during TLS negotiation.
      cnnAgent ||= new https.Agent({ lookup, ALPNProtocols: ["http/1.1"] });
      return cnnAgent;
    }
    return httpsAgent;
  };
};

const decodeHtmlEntity = (entity) => {
  const namedEntities = {
    amp: "&",
    apos: "'",
    gt: ">",
    lt: "<",
    quot: '"',
  };

  if (entity.startsWith("#x")) {
    return String.fromCodePoint(parseInt(entity.slice(2), 16));
  }

  if (entity.startsWith("#")) {
    return String.fromCodePoint(parseInt(entity.slice(1), 10));
  }

  return namedEntities[entity] || `&${entity};`;
};

const decodeHtml = (value) => {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (_, entity) =>
    decodeHtmlEntity(entity.toLowerCase())
  );
};

const parseAttributes = (tag) => {
  const attributes = {};
  const attributePattern = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match;

  while ((match = attributePattern.exec(tag)) !== null) {
    attributes[match[1].toLowerCase()] = decodeHtml(
      match[2] || match[3] || match[4] || ""
    );
  }

  return attributes;
};

const toAbsoluteImageUrl = (imageUrl, pageUrl) => {
  try {
    const parsed = new URL(imageUrl, pageUrl);
    const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password ||
        hostname === "localhost" || hostname.endsWith(".localhost") ||
        (net.isIP(hostname) && !isPublicAddress(hostname))) {
      return "";
    }
    return parsed.toString();
  } catch (error) {
    return "";
  }
};

// Economic Times lists sizes in the path. Rank only variants of the same article's lead photo.
const economicTimesWidth = (page, preview, node, image) => {
  if (node.url !== page || node.mainEntityOfPage !== page.replace("/amp_articleshow/", "/articleshow/")) return;
  const lead = /^https:\/\/m\.economictimes\.com\/thumb\/width-\d+,height-\d+,imgsize-(?<size>\d+),msid-(?<id>\d+)\/(?<file>[\w-]+\.jpg)$/.exec(preview)?.groups;
  const variant = /^https:\/\/m\.economictimes\.com\/thumb\/msid-(?<id>\d+),width-(?<width>\d+),height-\d+,resizemode-4,imgsize-(?<size>\d+)\/(?<file>[\w-]+\.jpg)$/.exec(image)?.groups;
  if (lead && variant && lead.id === variant.id && lead.size === variant.size && lead.file === variant.file) return variant.width;
};

const articleSchemaImages = (html, page, preview) => {
  const images = [];
  const scripts = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let match;
  while ((match = scripts.exec(html)) !== null) {
    if (parseAttributes(match[1]).type?.toLowerCase() !== "application/ld+json") continue;
    let value;
    try { value = JSON.parse(match[2]); } catch { continue; }
    const nodes = Array.isArray(value) ? value.slice(0, 256) : [value];
    for (let index = 0; index < nodes.length && index < 256; index += 1) {
      const node = nodes[index];
      if (!node || typeof node !== "object" || Array.isArray(node)) continue;
      if (Array.isArray(node["@graph"])) nodes.push(...node["@graph"].slice(0, Math.max(0, 256 - nodes.length)));
      const types = Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
      if (!types.some(type => ["Article", "NewsArticle", "BlogPosting"].includes(type))) continue;
      for (const image of Array.isArray(node.image) ? node.image : [node.image]) {
        if (typeof image === "string") images.push({ url: image, width: preview && economicTimesWidth(page, preview, node, image) });
        else if (image && typeof image === "object") {
          if (typeof image.url === "string") images.push({ url: image.url, width: image.width });
          if (typeof image.contentUrl === "string") images.push({ url: image.contentUrl, width: image.width });
        }
      }
    }
  }
  return images;
};

const contentImageLinks = (html, pageUrl) => {
  const images = [];
  const stack = [];
  const voidTags = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
  const excludedTags = new Set(["header", "footer", "nav", "template", "noscript"]);
  const decorative = /(?:^|[^a-z])(?:header|footer|navigation|logo|icon|avatar|badge|sprite|related|ads?|advertisement)(?:[^a-z]|$)/i;
  const tags = /<(\/?)([a-z][a-z0-9:-]*)\b[^>]*>/gi;
  // Script text and comments are not article markup.
  const markup = html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  const normalizeLabel = value => decodeHtml(value.replace(/<[^>]*>/g, " ")).normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
  const headings = [...markup.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/gi)].map(match => normalizeLabel(match[1]));
  const primaryHeading = headings.length === 1 ? headings[0] : "";
  let match;
  while ((match = tags.exec(markup)) !== null) {
    const tag = match[2].toLowerCase();
    if (match[1]) {
      const index = stack.findLastIndex(entry => entry.tag === tag);
      if (index !== -1) stack.length = index;
      continue;
    }
    const attributes = parseAttributes(match[0]);
    const excluded = excludedTags.has(tag) || (!["html", "body"].includes(tag) && decorative.test([attributes.id, attributes.class, attributes.alt, attributes.src, attributes.href].join(" ")));
    const hasSemanticMain = stack.some(entry => entry.main);
    if (tag === "img" && !excluded && /^\d+$/.test(attributes.width || "") && Number(attributes.width) >= 300 &&
        /^\d+$/.test(attributes.height || "") && Number(attributes.height) >= 150 &&
        attributes.src && toAbsoluteImageUrl(attributes.src, pageUrl) &&
        (hasSemanticMain || stack.some(entry => entry.legacyMain)) && !stack.some(entry => entry.excluded)) {
      const anchor = stack.findLast(entry => entry.tag === "a");
      const image = anchor?.href && toAbsoluteImageUrl(anchor.href, pageUrl);
      const inSidebar = stack.some(entry => entry.sidebar);
      const identifiesArticle = primaryHeading && anchor && [anchor.label, anchor.title].some(label => label && normalizeLabel(label) === primaryHeading);
      if (((hasSemanticMain && !inSidebar) || identifiesArticle) && image && /\.(?:jpe?g|png|webp|gif|avif)$/i.test(new URL(image).pathname)) images.push(image);
    }
    if (!voidTags.has(tag) && !/\/\s*>$/.test(match[0])) {
      if (stack.length >= 256) return images;
      stack.push({ tag, excluded, href: attributes.href, label: attributes["aria-label"], title: attributes.title,
        main: tag === "main" || tag === "article" || attributes.role === "main", legacyMain: attributes.id === "main",
        sidebar: tag === "aside" || /(?:^|[^a-z])sidebar(?:[^a-z]|$)/i.test([attributes.id, attributes.class].join(" ")) });
    }
  }
  return images;
};

const declaredImageWidth = (value) => {
  if (!/^\d+$/.test(value ?? "")) return null;
  const width = Number(value);
  return Number.isSafeInteger(width) && width > 0 ? width : null;
};

const cbcWorldId = value => /^https:\/\/www\.cbc\.ca\/news\/world\/[a-z0-9-]+-(\d+\.\d+)$/.exec(value)?.[1];

// Match the article's own lead photo to the same asset in its social metadata.
const cbcLeadImage = (metadata, articleUrl, pageUrl, ogImages, renamed) => {
  const article = URL.parse(articleUrl);
  if (!article || !["www.cbc.ca", "cbc.ca"].includes(article.hostname) ||
      !isPublisherUrl(articleUrl, { httpsOnly: true }) ||
      !/^\/news\/(?:[a-z0-9-]+\/)+[a-z0-9-]+-\d+\.\d+\/?$/.test(article.pathname)) return "";
  const sameStory = value => {
    const url = URL.parse(value);
    return url && ["www.cbc.ca", "cbc.ca"].includes(url.hostname) &&
      isPublisherUrl(value, { httpsOnly: true }) && url.pathname.replace(/\/$/, "") === article.pathname.replace(/\/$/, "");
  };
  if (!renamed && !sameStory(pageUrl)) return "";
  const canonical = [...metadata.matchAll(/<link\b[^>]*>/gi)].map(([tag]) => parseAttributes(tag))
    .filter(link => link.rel === "canonical");
  if (canonical.length !== 1 || (renamed ? canonical[0].href !== pageUrl : !sameStory(canonical[0].href))) return "";
  const leads = [...metadata.matchAll(/<img\b[^>]*>/gi)].map(([tag]) => parseAttributes(tag))
    .filter(img => img["data-cy"] === "leadmedia-story-img");
  const src = leads[0]?.src;
  if (leads.length !== 1 || !CBC_FULL_IMAGE.test(src)) return "";
  return ogImages.some(({ url }) => url === src ||
    (url.startsWith(src) && /^Resize%3D\d+$/i.test(url.slice(src.length)))) ? src : "";
};

// The Gleaner's social image is square. Use a wider lead only for the same article and photo.
const gleanerLeadImage = (metadata, articleUrl, pageUrl, ogImages) => {
  const article = URL.parse(articleUrl);
  if (article?.origin !== "https://jamaica-gleaner.com" || article.username || article.password ||
      !/^\/article\/world-news\/\d{8}\/[a-z0-9-]+$/.test(article.pathname) || ogImages.length !== 1) return "";
  const page = URL.parse(pageUrl);
  const canonical = [...metadata.matchAll(/<link\b[^>]*>/gi)].map(([tag]) => parseAttributes(tag))
    .filter(link => link.rel === "canonical");
  if (canonical.length !== 1 || page?.origin !== article.origin || page.pathname !== article.pathname ||
      page.username || page.password ||
      canonical[0].href?.replace(/^http:/, "https:") !== article.origin + article.pathname) return "";
  const asset = ogImages[0].url.match(/^https?:\/\/jamaica-gleaner\.com\/sites\/default\/files\/styles\/1_1_large\/public\/media\/article_images\/(\d{4}\/\d{2}\/\d{2}\/\d+\/\d+\.jpg)(?:\?|$)/)?.[1];
  if (!asset) return "";
  const visible = metadata.replace(/<template\b[^>]*>[\s\S]*?(?:<\/template>|$)/gi, "");
  const leads = [...visible.matchAll(/(<div\b[^>]*>)\s*<picture\b[^>]*>([\s\S]*?)<\/picture>/gi)]
    .filter(([, tag]) => parseAttributes(tag).class?.split(/\s+/).includes("article--featured-image"));
  if (leads.length !== 1) return "";
  let best = "";
  let widest = Math.max(800, declaredImageWidth(ogImages[0].width) || 0);
  for (const [tag] of leads[0][2].matchAll(/<source\b[^>]*>/gi)) {
    const { srcset, type, width, height } = parseAttributes(tag);
    if (type !== "image/jpeg" || !(Number(width) > widest && Number(height) > 0 && Number(width) > Number(height))) continue;
    for (const entry of (srcset || "").split(",")) {
      const match = entry.trim().match(/^(\/sites\/default\/files\/styles\/hero_[sml]_x2_scaled\/public\/media\/article_images\/([\d/]+\.jpg)\?itok=[\w-]{8})\s+(\d+)w$/);
      if (match && match[2] === asset && match[3] === width) {
        best = article.origin + match[1];
        widest = Number(width);
      }
    }
  }
  return best;
};

const extractMetaImage = (html, pageUrl, { publisherOnly = false, onCbcImage, articleUrl, renamedCbc } = {}) => {
  if (typeof html !== "string") return "";
  const boundedHtml = Buffer.from(html).subarray(0, DEFAULT_MAX_BYTES).toString("utf8");
  const metadata = boundedHtml.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  const ogImages = [];
  const twitterImages = [];
  const links = [];
  let lastOgImage;
  for (const [tag] of metadata.matchAll(/<meta\b[^>]*>/gi)) {
    const attributes = parseAttributes(tag);
    const key = (attributes.property || attributes.name || "").toLowerCase();
    if (["og:image", "og:image:url", "og:image:secure_url"].includes(key) && attributes.content) {
      lastOgImage = { url: attributes.content };
      ogImages.push(lastOgImage);
    } else if (key === "og:image:width" && lastOgImage) {
      lastOgImage.width = attributes.content;
    } else if (["twitter:image", "twitter:image:src"].includes(key) && attributes.content) {
      twitterImages.push({ url: attributes.content });
    }
  }
  for (const [tag] of metadata.matchAll(/<link\b[^>]*>/gi)) {
    const attributes = parseAttributes(tag);
    if ((attributes.rel || "").toLowerCase().split(/\s+/).includes("image_src") && attributes.href) {
      links.push({ url: attributes.href });
    }
  }
  if (publisherOnly && articleUrl?.startsWith("https://jamaica-gleaner.com/")) {
    const lead = gleanerLeadImage(metadata, articleUrl, pageUrl, ogImages);
    if (lead) return lead;
  }
  if (publisherOnly && onCbcImage) {
    const lead = cbcLeadImage(metadata, articleUrl, pageUrl, ogImages, renamedCbc);
    if (lead) {
      onCbcImage(lead, "cbc_article");
      return lead;
    }
    if (renamedCbc) return "";
  }
  const allowedUrl = (url) => url && (!publisherOnly || (isPublisherUrl(url) && !isGenericCover(url)));
  const etPreview = publisherOnly && articleUrl === pageUrl && ogImages.length === 1 &&
    /^https:\/\/m\.economictimes\.com\/(?:[a-z0-9-]+\/)+amp_articleshow\/\d+\.cms$/.test(pageUrl) && ogImages[0].url;
  const candidates = [...ogImages, ...twitterImages, ...links, ...articleSchemaImages(boundedHtml, pageUrl, etPreview)];
  let first;
  let widest;
  for (const candidate of candidates) {
    const url = toAbsoluteImageUrl(candidate.url, pageUrl);
    if (!allowedUrl(url)) continue;
    const width = imageUrlWidth(url) ?? declaredImageWidth(candidate.width);
    const image = { url, width };
    first ||= image;
    if (width && (!widest || width > widest.width)) widest = image;
  }
  // Keep an unmeasured primary image ahead of known thumbnail-sized alternatives.
  if (widest && (first.width !== null || widest.width > 320)) return widest.url;
  if (first) return first.url;
  if (publisherOnly && candidates.some(({ url }) => isGenericCover(toAbsoluteImageUrl(url, pageUrl)))) return "";
  return contentImageLinks(boundedHtml, pageUrl).find(allowedUrl) || "";
};

const mapWithConcurrency = async (items, concurrency, mapper) => {
  const limit = Math.max(1, concurrency || 1);
  const results = new Array(items.length);
  let nextIndex = 0;

  const worker = async () => {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await mapper(items[currentIndex], currentIndex);
    }
  };

  // Drain active workers before reporting failure so completion counts stay final.
  const workers = await Promise.allSettled(
    Array.from({ length: Math.min(limit, items.length) }, () => worker())
  );
  const failed = workers.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;

  return results;
};

const readResponseBody = async (response, maxBytes, measureImage = false, headOnly = false) => {
  // A slow body can outlast the timeout even after the image header has arrived.
  let nextCheck = 10;
  const hasWidth = (chunks, size) => {
    if (!measureImage || size < nextCheck) return false;
    // Check short headers first, then limit rescans of JPEG metadata.
    nextCheck = size < 24 ? 24 : size < 30 ? 30 : size * 2;
    return imageWidthFromBytes(chunks.length === 1 ? chunks[0] : Buffer.concat(chunks)) > 0;
  };

  if (!response.body || typeof response.body.on !== "function") {
    if (measureImage) {
      if (!response.body?.getReader) return Buffer.alloc(0);
      const reader = response.body.getReader();
      const chunks = [];
      let size = 0;
      try {
        while (size < maxBytes) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = Buffer.from(value).subarray(0, maxBytes - size);
          chunks.push(chunk);
          size += chunk.length;
          if (hasWidth(chunks, size)) break;
        }
        return Buffer.concat(chunks);
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    }
    const text = await response.text();
    return text.slice(0, maxBytes);
  }

  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    let settled = false;

    const resolveOnce = () => {
      if (settled) {
        return;
      }
      settled = true;
      const bytes = Buffer.concat(chunks);
      resolve(measureImage ? bytes : bytes.toString("utf8"));
    };

    response.body.on("data", (chunk) => {
      if (settled) {
        return;
      }

      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = maxBytes - size;
      if (remaining <= 0) {
        resolveOnce();
        response.body.destroy();
        return;
      }

      chunks.push(
        buffer.length > remaining ? buffer.slice(0, remaining) : buffer
      );
      size += buffer.length;

      const headComplete = headOnly && /<\/head\s*>/i.test(Buffer.concat(chunks).toString());
      if (size >= maxBytes || hasWidth(chunks, size) || headComplete) {
        resolveOnce();
        response.body.destroy();
      }
    });

    response.body.on("error", (error) => {
      if (settled) {
        return;
      }
      reject(error);
    });
    response.body.on("end", resolveOnce);
  });
};

const destroyResponseBody = async (response) => {
  if (!response || !response.body) {
    return;
  }

  if (typeof response.body.destroy === "function") {
    response.body.destroy();
    return;
  }

  if (typeof response.body.cancel === "function") {
    await Promise.resolve(response.body.cancel()).catch(() => {});
  }
};

const getHeader = (response, name) => {
  if (
    !response ||
    !response.headers ||
    typeof response.headers.get !== "function"
  ) {
    return "";
  }

  return response.headers.get(name) || "";
};

const responseDiagnostics = (response) => ({
  status: response.status,
  contentType: getHeader(response, "content-type"),
  server: getHeader(response, "server"),
  xCache: getHeader(response, "x-cache"),
  xDatadome: getHeader(response, "x-datadome"),
});

const reportArticleImageFailure = (options, failure) => {
  if (typeof options.onArticleImageFailure !== "function") {
    return;
  }

  options.onArticleImageFailure(sanitizeImageFailure({
    url: failure.url,
    reason: failure.reason,
    ...(failure.details || {}),
  }));
};

const withTimeout = async (operation, timeoutMs, onTimeout) => {
  let timeout;

  const timeoutPromise = new Promise((resolve) => {
    timeout = setTimeout(() => {
      onTimeout();
      resolve(null);
    }, timeoutMs);
  });

  try {
    return await Promise.race([operation, timeoutPromise]);
  } finally {
    clearTimeout(timeout);
  }
};

const normalizeHuffPostArticleUrl = (value) => {
  const url = URL.parse(value);
  if (!url || !["huffpost.com", "www.huffpost.com"].includes(url.hostname) ||
      !isPublisherUrl(value, { httpsOnly: true }) ||
      !/^\/entry\/[a-z0-9-]+_n_[a-f0-9]{24}\/$/.test(url.pathname)) return value;
  url.pathname = url.pathname.slice(0, -1);
  return url.href;
};

const fetchArticleImage = async (url, options = {}) => {
  const fetchImpl = normalizeFetch(options.fetchImpl || fetch);
  const maxBytes = options.maxBytes || DEFAULT_MAX_BYTES;
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const maxTransientRetries =
    options.maxTransientRetries ?? DEFAULT_MAX_TRANSIENT_RETRIES;
  const resolveHostname = options.resolveHostname || dns.lookup;
  const agent = makeSafeAgent(resolveHostname, { cnnArticle: true });
  let nextUrl = normalizeHuffPostArticleUrl(url);
  const worldId = options.publisherOnly && options.onCbcImage && cbcWorldId(url);
  let renamedCbc = false;
  let redirectCount = 0;
  let transientRetryCount = 0;

  while (redirectCount <= maxRedirects) {
    if (options.publisherOnly && !isPublisherUrl(nextUrl)) return "";
    const safeUrl = isSafeHttpUrl(nextUrl, { resolveHostname });
    const allowed = options.publisherOnly ? await withTimeout(safeUrl, timeoutMs, () => {}) : await safeUrl;
    if (!allowed) {
      reportArticleImageFailure(options, {
        url: nextUrl,
        reason: allowed === null ? "request_timeout" : "unsafe_url",
        details: {
          redirectCount,
          retryCount: transientRetryCount,
        },
      });
      return "";
    }

    if (options.takePublisherRequest && !options.takePublisherRequest()) return "";

    const hostname = new URL(nextUrl).hostname;
    const headers = PUBLISHER_ARTICLE_HEADERS.get(hostname) || DEFAULT_ARTICLE_HEADERS;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let requestTimedOut = false;
    let response;

    try {
      response = await withTimeout(
        fetchImpl(nextUrl, {
          headers,
          agent,
          redirect: "manual",
          signal: controller.signal,
          timeout: timeoutMs,
        }),
        timeoutMs,
        () => {
          requestTimedOut = true;
          controller.abort();
        }
      );

      if (!response) {
        if (
          canRetryTransientFailure(transientRetryCount, maxTransientRetries)
        ) {
          transientRetryCount += 1;
          continue;
        }
        reportArticleImageFailure(options, {
          url: nextUrl,
          reason: requestTimedOut ? "request_timeout" : "empty_response",
          details: {
            redirectCount,
            retryCount: transientRetryCount,
            timeoutMs,
          },
        });
        return "";
      }

      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        if (!location) {
          reportArticleImageFailure(options, {
            url: nextUrl,
            reason: "redirect_missing_location",
            details: {
              ...responseDiagnostics(response),
              redirectCount,
              retryCount: transientRetryCount,
            },
          });
          return "";
        }
        nextUrl = new URL(location, nextUrl).toString();
        if (worldId) {
          if (redirectCount || ![301, 308].includes(response.status) || cbcWorldId(nextUrl) !== worldId) return "";
          renamedCbc = true;
        }
        redirectCount += 1;
        continue;
      }

      if (!response.ok) {
        const canRetry =
          TRANSIENT_RESPONSE_STATUSES.has(response.status) &&
          canRetryTransientFailure(transientRetryCount, maxTransientRetries);

        if (canRetry) {
          transientRetryCount += 1;
          continue;
        }

        reportArticleImageFailure(options, {
          url: nextUrl,
          reason: "http_status",
          details: {
            ...responseDiagnostics(response),
            redirectCount,
            retryCount: transientRetryCount,
          },
        });
        return "";
      }

      const contentType = response.headers.get("content-type") || "";
      if (contentType && !contentType.toLowerCase().includes("text/html")) {
        reportArticleImageFailure(options, {
          url: nextUrl,
          reason: "non_html_response",
          details: {
            ...responseDiagnostics(response),
            redirectCount,
            retryCount: transientRetryCount,
          },
        });
        return "";
      }

      let htmlTimedOut = false;
      let html;

      try {
        html = await withTimeout(
          readResponseBody(response, maxBytes),
          timeoutMs,
          () => {
            htmlTimedOut = true;
            controller.abort();
          }
        );
      } catch (error) {
        if (
          canRetryTransientFailure(transientRetryCount, maxTransientRetries)
        ) {
          transientRetryCount += 1;
          continue;
        }
        reportArticleImageFailure(options, {
          url: nextUrl,
          reason: "body_read_error",
          details: {
            ...responseDiagnostics(response),
            redirectCount,
            retryCount: transientRetryCount,
            errorName: error.name,
            errorMessage: error.message,
          },
        });
        return "";
      }

      if (!html) {
        reportArticleImageFailure(options, {
          url: nextUrl,
          reason: htmlTimedOut ? "body_read_timeout" : "empty_html",
          details: {
            ...responseDiagnostics(response),
            redirectCount,
            retryCount: transientRetryCount,
            timeoutMs,
          },
        });
        return "";
      }

      const image = extractMetaImage(html, nextUrl, { ...options, articleUrl: url, renamedCbc });
      if (!image) {
        reportArticleImageFailure(options, {
          url: nextUrl,
          reason: "no_meta_image",
          details: {
            ...responseDiagnostics(response),
            redirectCount,
            retryCount: transientRetryCount,
            bytesRead: Buffer.byteLength(html),
          },
        });
        return "";
      }

      return !options.publisherOnly || isPublisherUrl(image) ? image : "";
    } catch (error) {
      if (canRetryTransientFailure(transientRetryCount, maxTransientRetries)) {
        transientRetryCount += 1;
        continue;
      }
      reportArticleImageFailure(options, {
        url: nextUrl,
        reason: "fetch_error",
        details: {
          redirectCount,
          retryCount: transientRetryCount,
          errorName: error.name,
          errorMessage: error.message,
        },
      });
      return "";
    } finally {
      await destroyResponseBody(response);
      clearTimeout(timeout);
    }
  }

  reportArticleImageFailure(options, {
    url: nextUrl,
    reason: "too_many_redirects",
    details: {
      redirectCount,
      retryCount: transientRetryCount,
      maxRedirects,
    },
  });
  return "";
};

const imageWidthFromBytes = (bytes) => {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return bytes.readUInt32BE(16);
  if (bytes.length >= 10 && /^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6))) return bytes.readUInt16LE(6);
  if (bytes.length >= 30 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
    const kind = bytes.toString("ascii", 12, 16);
    if (kind === "VP8X") return bytes.readUIntLE(24, 3) + 1;
    if (kind === "VP8L" && bytes[20] === 0x2f) return (bytes.readUInt16LE(21) & 0x3fff) + 1;
    if (kind === "VP8 " && bytes.subarray(23, 26).equals(Buffer.from([0x9d, 1, 0x2a]))) return bytes.readUInt16LE(26) & 0x3fff;
  }
  if (bytes.length >= 4 && bytes.readUInt16BE(0) === 0xffd8) {
    let offset = 2;
    while (offset + 4 <= bytes.length && bytes[offset] === 0xff) {
      const marker = bytes[offset + 1];
      offset += 2;
      const size = bytes.readUInt16BE(offset);
      if (size < 2) return null;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        return size >= 7 && offset + 7 <= bytes.length ? bytes.readUInt16BE(offset + 5) : null;
      }
      offset += size;
    }
  }
  return null;
};

// Keep the validated hostname for TLS and pin curl to a single public address.
const readPinnedResponse = async (url, resolveHostname, signal, onFailure, { article = false, maxTime = 1.5 } = {}) => {
  const results = await resolveHostname(url.hostname, { all: true });
  const addresses = Array.isArray(results) ? results : [results];
  const selected = selectPublicAddress(addresses);
  if (!selected || !addresses.every(({ address }) => isPublicAddress(address)) || signal.aborted) return null;
  const ip = net.isIPv6(selected.address) ? `[${selected.address}]` : selected.address;
  const bodyLimit = article ? DEFAULT_MAX_BYTES : 65536;
  const request = article
    ? ["--compressed", ...Object.entries(DEFAULT_ARTICLE_HEADERS).flatMap(([key, value]) => ["--header", `${key}: ${value}`])]
    : ["--range", "0-65535", "--header", "Accept: image/*", "--user-agent", F5_USER_AGENT];
  const child = childProcess.spawn("/usr/bin/curl", [
    "-q", "--silent", "--globoff", "--noproxy", "*", "--proto", "=https", "--http2",
    "--resolve", `${url.hostname}:443:${ip}`, "--retry", "0", "--max-time", String(maxTime),
    "--no-location", "--no-buffer", "--include", ...request,
    "--url", url.href,
  ], { env: {}, stdio: ["ignore", "pipe", "ignore"] });
  return new Promise((resolve) => {
    const headerLimit = 8192;
    const bytes = Buffer.alloc(headerLimit + bodyLimit);
    let size = 0;
    let body = 0;
    let done = false;
    const abort = () => finish(null, "request_timeout", undefined, true);
    const finish = (result, reason, status, connectionFailure = false, widthOutcome) => {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", abort);
      if (child.exitCode === null) child.kill();
      child.stdout.destroy();
      if (reason) onFailure?.({ reason, status, ...(connectionFailure && !size ? { noResponse: true } : {}),
        ...(widthOutcome ? { widthOutcome } : {}) });
      resolve(result);
    };
    signal.addEventListener("abort", abort, { once: true });
    child.once("error", () => finish(null, "fetch_error", undefined, false, "process"));
    child.once("close", code => {
      // Only connection failures before any headers can defer sizing to the browser.
      const connectionFailure = [7, 16, 28, 35, 52, 55, 56, 92].includes(code);
      const outcome = size ? "response" : code === 60 ? "certificate" : code === 28 ? "timeout" :
        connectionFailure ? "connect" : "transport";
      finish(null, code === 28 ? "request_timeout" : "fetch_error", undefined, connectionFailure, outcome);
    });
    child.stdout.once("error", () => finish(null, "fetch_error"));
    child.stdout.on("data", chunk => {
      if (done) return;
      const previous = size;
      size += chunk.copy(bytes, size);
      if (!body) {
        const end = bytes.subarray(0, size).indexOf("\r\n\r\n");
        if (end < 0 && size < headerLimit) return;
        if (end < 0 || end + 4 > headerLimit) return finish(null, "fetch_error");
        const headers = bytes.toString("ascii", 0, end);
        const status = Number(/^HTTP\/[\d.]+ (\d{3})\b/.exec(headers)?.[1]);
        if (status !== 200 && (article || status !== 206)) return finish(null, "http_status", status);
        if (article && !/^content-type:\s*text\/html(?:;|$)/im.test(headers)) return finish(null, "non_html_response", status);
        body = end + 4;
      }
      const data = bytes.subarray(body, Math.min(size, body + bodyLimit));
      if (article) {
        // Include the overlap when the closing tag spans two chunks.
        const end = data.indexOf("</head>", Math.max(0, previous - body - 6));
        if (end >= 0) return finish(data.toString("utf8", 0, end + 7));
        if (data.length === bodyLimit) finish(null, "no_meta_image", 200);
        return;
      }
      const width = imageWidthFromBytes(data);
      if (width || data.length === bodyLimit) finish(width);
    });
  });
};

// Chron can return HTTP 200 without metadata to the normal article client.
// Read the canonical head in one HTTP/2 request and require the story's own Hearst photo.
const chronCover = async (url, options) => {
  if (!options.takePublisherRequest()) return "";
  const timeout = Math.min(options.timeoutMs || DEFAULT_TIMEOUT_MS, 2000);
  const controller = new AbortController();
  const failure = ({ reason, status }) => reportArticleImageFailure(options, { url: url.href, reason, details: { status } });
  try {
    const head = await withTimeout(readPinnedResponse(url, options.resolveHostname || dns.lookup, controller.signal,
      failure, { article: true, maxTime: timeout / 1000 }), timeout, () => controller.abort());
    if (!head) return "";
    const tags = head.replace(/<!--[^]*?-->|<(script|style)\b[^>]*>[^]*?<\/\1\s*>/gi, "");
    const canonical = [...tags.matchAll(/<link\b[^>]*>/gi)].map(([tag]) => parseAttributes(tag)).filter(tag => tag.rel === "canonical");
    const meta = [...tags.matchAll(/<meta\b[^>]*>/gi)].map(([tag]) => parseAttributes(tag));
    const photos = meta.filter(tag => tag.property === "og:image");
    const image = photos[0]?.content;
    if (canonical.length === 1 && canonical[0].href === url.href && photos.length === 1 &&
        meta.every(tag => tag.name !== "twitter:image" || tag.content === image) &&
        meta.every(tag => tag.property !== "og:url" || tag.content === url.href) &&
        /^https:\/\/s\.hdnux\.com\/photos\/(?:\d+\/){6}rawImage\.jpg$/.test(image)) return image;
    failure({ reason: "no_meta_image", status: 200 });
  } catch {
    failure({ reason: "fetch_error" });
  }
  return "";
};

const fetchImageWidth = async (url, options = {}) => {
  const fetchImpl = normalizeFetch(options.fetchImpl || fetch);
  const resolveHostname = options.resolveHostname || dns.lookup;
  const controller = new AbortController();
  const timeoutMs = options.imageTimeoutMs || 1500;
  let response;
  const operation = async () => {
    let nextUrl = url;
    for (let redirects = 0; redirects <= 2; redirects += 1) {
      if (options.publisherOnly && !isPublisherUrl(nextUrl, options)) return null;
      const target = URL.parse(nextUrl);
      const cbcPhoto = target?.origin === "https://i.cbc.ca" && !target.username && !target.password &&
        target.pathname.startsWith("/ais/");
      if (!options.fetchImpl && (cbcPhoto || SBS_IMAGE.test(nextUrl))) {
        return readPinnedResponse(target, resolveHostname, controller.signal, options.onImageFailure);
      }
      if (!(await isSafeHttpUrl(nextUrl, { resolveHostname })) || controller.signal.aborted) return null;
      response = await fetchImpl(nextUrl, {
        headers: { Accept: "image/*", Range: "bytes=0-65535" },
        agent: makeSafeAgent(resolveHostname), redirect: "manual", signal: controller.signal,
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (options.noImageRedirects) return null;
        const location = getHeader(response, "location");
        if (!location) return null;
        nextUrl = new URL(location, nextUrl).href;
        await destroyResponseBody(response);
        response = null;
        continue;
      }
      if (!response.ok) return null;
      return imageWidthFromBytes(await readResponseBody(response, 64 * 1024, true));
    }
    return null;
  };
  try {
    return await withTimeout(operation(), timeoutMs, () => controller.abort());
  } catch {
    return null;
  } finally {
    await destroyResponseBody(response);
  }
};

const redditImageSource = (data) => {
  if (data.preview) {
    if (data.preview.images) {
      if (data.preview.images.length > 0) {
        const image = data.preview.images[0];
        const candidates = [image.source, ...(image.resolutions || [])].filter((candidate) => candidate?.url);
        let preferred = candidates[0];
        const width = (candidate) => imageUrlWidth(candidate.url) || (Number.isFinite(candidate.width) && candidate.width > 0 ? candidate.width : null);
        for (const candidate of candidates.slice(1)) {
          if (width(preferred) !== null && width(candidate) > width(preferred)) preferred = candidate;
        }
        if (preferred) {
          return preferred.url.replace(/amp;/g, "");
        }
      }
    }
  }

  if (data.is_gallery) {
    if (data.gallery_data) {
      if (data.gallery_data.items) {
        if (data.gallery_data.items.length > 0) {
          const media =
            data.media_metadata &&
            data.media_metadata[data.gallery_data.items[0].media_id];
          if (media && media.s && media.s.u) {
            return media.s.u.replace(/amp;/g, "");
          }
        }
      }
    }
  }

  if (hasUsableThumbnail(data.thumbnail)) {
    return data.thumbnail.replace(/amp;/g, "");
  }

  return "";
};

const isExternalLinkPost = (data) => {
  if (data.is_video || data.is_gallery || data.is_self || data.rpan_video || (data.post_hint && data.post_hint !== "link")) return false;
  try {
    const url = new URL(data.url_overridden_by_dest || data.url);
    return ["http:", "https:"].includes(url.protocol) && !/(^|\.)(reddit\.com|redd\.it)$/.test(url.hostname);
  } catch {
    return false;
  }
};

const NYT_FEED_TTL_MS = 5 * 60_000;
const PUBLISHER_FEED_MAX_BYTES = 256 * 1024;
const PEOPLE_FEED = "https://feeds-api.dotdashmeredith.com/v1/rss/google/6bb3396f-8157-4dc5-8fcf-c1bd9d415be8";
const PBS_RSS_BASE = "https://www.pbs.org/newshour/feeds/rss/";
const HILL_PARTNER_FEED = "https://thehill.com/feed/?feed=partnerfeed-news-feed&format=rss";
const FRANCE24_IMAGE_HOST = "s.france24.com";
const CNN_PARTNER_FEED = "https://feeds.cnn.com/feed/faurecia/all.rss";
const AXIOS_TOP_FEED = "https://api.axios.com/feed/top/";
const AP_US_NEWS_FEED = "https://flipboard.com/@associatedpress/u.s.-news-lhl4uphvz.rss";
const AP_HEALTH_FEED = "https://flipboard.com/@associatedpress/health-l59qepnvz.rss";
const AP_INTERNATIONAL_FEED = "https://flipboard.com/@associatedpress/international-news-miluvhmaz.rss";
const AP_TOP_STORIES_FEED = "https://flipboard.com/@associatedpress/top-stories-u7govdf1z.rss";
const AP_POLITICS_FEED = "https://flipboard.com/@associatedpress/politics-h8vn14lnz.rss";
const AP_BUSINESS_FEED = "https://flipboard.com/@associatedpress/business-and-finance-pbj3bpclz.rss";
const AP_SPORTS_FEED = "https://flipboard.com/@associatedpress/sports-uv5v9mtcz.rss";
// Slug terms only select the feed. The complete article path must still match.
const AP_SPORTS_PATH = /(?:^\/article\/|-)(?:nba|wnba|nfl|nhl|mlb|ncaa|olympics|handball|basketball|football|soccer|baseball|hockey|tennis|world-cup)-/;
const AP_NEWS_FALLBACKS = [AP_TOP_STORIES_FEED, AP_HEALTH_FEED, AP_BUSINESS_FEED];
const SCMP_CHINA_FEED = "https://www.scmp.com/rss/4/feed/";
const SCMP_CHINA_ECONOMY_FEED = "https://www.scmp.com/rss/318421/feed/";
const SCMP_WORLD_FEED = "https://www.scmp.com/rss/5/feed/";
const NYT_RSS_BASE = "https://rss.nytimes.com/services/xml/rss/nyt/";
const LGBTQ_NATION_FEED = "https://www.lgbtqnation.com/feed/";
const KANSAS_REFLECTOR_FEED = "https://kansasreflector.com/feed/localFeed";
const ATLANTIC_FEED = "https://www.theatlantic.com/feed/all/";
const SCHEDULED_PUBLISHER_FEED_TTL_MS = 30 * 60_000;
const NYT_FALLBACK_TIMEOUT_MS = 1500;
const CBC_FEED_TIMEOUT_MS = 2000;
const CBC_FULL_IMAGE = /^https:\/\/i\.cbc\.ca\/ais\/(?:[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|1\.\d{7}),\d+\/full\/max\/0\/default\.jpg\?im=Crop%2C[^&#]+$/i;
const NYT_SECTION_FEEDS = new Map([
  ["us", "US"], ["world", "World"], ["technology", "Technology"], ["business", "Business"],
  ["arts", "Arts"], ["movies", "Movies"], ["upshot", "Upshot"], ["opinion", "Opinion"],
]);
const publisherFeedCaches = new WeakMap();

const nytArticlePath = (value) => {
  const url = URL.parse(value);
  if (!url || !["nytimes.com", "www.nytimes.com"].includes(url.hostname) ||
      !isPublisherUrl(value, { httpsOnly: true }) ||
      !/^\/\d{4}\/\d{2}\/\d{2}\/(?:[a-z0-9-]+\/)+[a-z0-9-]+\.html$/.test(url.pathname)) return "";
  return url.pathname;
};

const nytSectionArticlePath = section => value => {
  const article = nytArticlePath(value);
  return article.split("/")[4] === section ? article : "";
};

// Some shared World links use the complete headline as the slug instead of the RSS slug.
const nytWorldAlias = (item, article, link, images) => {
  const title = decodeHtml(item.match(/<title>([^<]+)<\/title>/i)?.[1] || "").trim();
  if (title.length < 50 || title.split(/\s+/).length < 8) return;
  const slug = title.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const key = "headline:" + article.slice(0, article.lastIndexOf("/") + 1) + slug + ".html";
  const guid = item.match(/<guid isPermaLink="true">([^<]+)<\/guid>/i)?.[1]?.trim();
  const valid = !images.has(key) && link === "https://www.nytimes.com" + article && guid === link &&
    item.match(/<title\b/gi)?.length === 1 && item.match(/<link\b/gi)?.length === 1 &&
    item.match(/<guid\b/gi)?.length === 1 && item.match(/<media:content\b/gi)?.length === 1;
  images.set(key, valid ? { article, title } : null);
};

const news18WorldPath = value => {
  const url = URL.parse(value);
  if (url?.origin !== "https://www.news18.com" || url.username || url.password ||
      !/^\/(?:amp\/)?world\/[a-z0-9-]+-\d{8}\.html$/.test(url.pathname)) return "";
  return url.pathname.replace(/^\/amp\//, "/");
};

const isPeopleUrl = value => ["people.com", "www.people.com"].includes(URL.parse(value)?.hostname);
const peopleArticlePath = value => {
  const url = URL.parse(value);
  if (!isPeopleUrl(value) || !isPublisherUrl(value, { httpsOnly: true }) ||
      !/^\/(?:[a-z0-9-]+-\d{7,9}|[a-z0-9-]+\/[a-z0-9-]+)\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const interceptArticlePath = (value) => {
  const url = URL.parse(value);
  if (!url || url.hostname !== "theintercept.com" || !isPublisherUrl(value, { httpsOnly: true }) ||
      !/^\/\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]+\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const lgbtqNationArticlePath = (value) => {
  const url = URL.parse(value);
  if (!url || !["lgbtqnation.com", "www.lgbtqnation.com"].includes(url.hostname) ||
      !isPublisherUrl(value, { httpsOnly: true }) ||
      !/^\/\d{4}\/\d{2}\/[a-z0-9-]+\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const politicoPath = value => {
  const url = URL.parse(value);
  if (url?.hostname !== "www.politico.com" || !isPublisherUrl(value, { httpsOnly: true }) ||
      !/^\/news\/\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]+-\d{8}\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const politicoPhoto = value => {
  if (typeof value !== "string" || /politico-cms-shared-graphic/i.test(value)) return "";
  const asset = value.match(/^https:\/\/static\.politico\.com\/[\da-f]{2}\/[\da-f]{2}\/[\da-f]{28}\/(.+)$/i)?.[1];
  return /^[\w.-]+\.(?:jpe?g|png)$/i.test(asset) ||
    /^https-delivery-gettyimages\.com\/downloads\/\d+$/.test(asset) ? value : "";
};

const politicoSection = (article, sub, lastHour) => {
  if (sub === "politics") {
    let section;
    if (/[/-](?:ai|artificial-intelligence)-/.test(article)) section = "technology";
    else if (/[/-](?:trade|tariffs?)-/.test(article)) section = "trade";
    else if (!/[/-]white-house-/.test(article) &&
        /[/-](?:congress|senate|medicaid|house-(?:democrats|republicans|gop))-/.test(article)) section = "congress";
    else if (/[/-]pentagon-/.test(article)) section = "defense";
    // Try the topic first, then rotate feeds within one lookup per check.
    if (section) return [section, "politics-news", "white-house"][(lastHour || 0) % 3];
  }
  if (sub === "worldnews" && /[/-]pentagon-/.test(article)) {
    return lastHour === null || lastHour % 2 === 0 ? "defense" : "white-house";
  }
  if (lastHour === null || lastHour % 2 !== 1) return "white-house";
  if (sub === "worldnews") return "defense";
  return sub === "politics" ? "politics-news" : "white-house";
};

const fastCompanyPath = value => {
  const url = URL.parse(value);
  if (url?.hostname !== "www.fastcompany.com" || !isPublisherUrl(value, { httpsOnly: true }) ||
      !/^\/\d{8}\/[a-z0-9-]+\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const alNewsPath = value => {
  const url = URL.parse(value);
  if (url?.hostname !== "www.al.com" || !isPublisherUrl(value, { httpsOnly: true }) ||
      !/^\/news\/(?:[a-z-]+\/)?\d{4}\/\d{2}\/[a-z0-9-]+\.html$/.test(url.pathname)) return "";
  return url.pathname;
};

const siLivePath = value => {
  const url = URL.parse(value);
  if (url?.hostname !== "www.silive.com" || !isPublisherUrl(value, { httpsOnly: true }) ||
      !/^\/[a-z0-9-]+\/\d{4}\/\d{2}\/[a-z0-9-]+\.html$/.test(url.pathname)) return "";
  return url.pathname;
};

const bbcArticlePath = value => {
  const url = URL.parse(value);
  if (!["https://www.bbc.com", "https://www.bbc.co.uk"].includes(url?.origin) || url.username || url.password ||
      !/^\/news\/articles\/[a-z0-9]{13}\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const bbcUkPath = value => /^https:\/\/www\.bbc\.co\.uk\//.test(value) ? bbcArticlePath(value) : "";

const bbcPhoto = value => {
  const pattern = /^https:\/\/ichef\.bbci\.co\.uk\/ace\/branded_news\/\d+\/cpsprodpb\/[a-f0-9]+\/live\/[a-f0-9-]+\.jpg$/;
  return pattern.test(value) ? value : "";
};

const nbcNewYorkPath = value => {
  const url = URL.parse(value);
  if (!url || !["www.nbcnewyork.com", "nbcnewyork.com"].includes(url.hostname) ||
      !isPublisherUrl(value, { httpsOnly: true }) || !/^\/(?:[a-z0-9-]+\/)+\d+\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const nbcNewYorkPhoto = value => {
  const image = URL.parse(value);
  if (image?.hostname !== "media.nbcnewyork.com" || !isPublisherUrl(value, { httpsOnly: true }) ||
      !/^\/\d{4}\/\d{2}\/[^/]+\.(?:jpe?g|png|webp)$/i.test(image.pathname) || NBC_NY_TILE.test(image.href)) return "";
  return image.href;
};

const datedArticlePath = (host, trackingOnly = false) => value => {
  const url = URL.parse(value);
  if (!url || url.hostname !== host ||
      !isPublisherUrl(value, { httpsOnly: true }) ||
      (trackingOnly && (url.hash || [...url.searchParams.keys()].some(key => !key.startsWith("utm_")))) ||
      !/^\/\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]+\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const EL_PASO_MATTERS_ORIGIN = "https://elpasomatters.org";
const elPasoMattersPath = datedArticlePath("elpasomatters.org", true);
const euromaidanPath = datedArticlePath("euromaidanpress.com");
const ohioCapitalJournalPath = datedArticlePath("ohiocapitaljournal.com", true);
const mississippiTodayPath = datedArticlePath("mississippitoday.org");

const sectionArticlePath = host => value => {
  const url = URL.parse(value);
  if (url?.hostname !== host || !isPublisherUrl(value, { httpsOnly: true }) ||
      !/^\/[a-z0-9-]+\/[a-z0-9-]+\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const uPoliticsPath = value => {
  const url = URL.parse(value);
  if (url?.origin !== "https://upolitics.com" || url.username || url.password || url.hash ||
      [...url.searchParams.keys()].some(key => !key.startsWith("utm_")) ||
      !/^\/news\/[a-z0-9-]+\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const nativeNewsPath = sectionArticlePath("nativenewsonline.net");
const lawCrimePath = sectionArticlePath("lawandcrime.com");
const KXAN_ORIGIN = "https://www.kxan.com";
const KFOR_ORIGIN = "https://kfor.com";
const nexstarArticlePath = (origin, path) => value => {
  const url = URL.parse(value);
  if (url?.origin !== origin || url.username || url.password || url.hash ||
      [...url.searchParams.keys()].some(key => !key.startsWith("utm_")) ||
      !path.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const kxanInvestigationsPath = nexstarArticlePath(KXAN_ORIGIN, /^\/investigations\/[a-z0-9-]+\/?$/);
const kforLocalPath = nexstarArticlePath(KFOR_ORIGIN, /^\/news\/local\/[a-z0-9-]+\/?$/);

const calMattersPath = value => {
  const url = URL.parse(value);
  if (url?.hostname !== "calmatters.org" || !isPublisherUrl(value, { httpsOnly: true }) || url.hash ||
      [...url.searchParams.keys()].some(key => key !== "ref" && !key.startsWith("utm_")) ||
      !/^\/(?:[a-z0-9-]+\/){1,2}\d{4}\/(?:0[1-9]|1[0-2])\/[a-z0-9-]+\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const whoWhatWhyPath = value => {
  const url = URL.parse(value);
  if (url?.hostname !== "whowhatwhy.org" || !isPublisherUrl(value, { httpsOnly: true }) ||
      !/^\/(?:[a-z0-9-]+\/){1,2}[a-z0-9-]+\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const pbsArticlePath = (value, section) => {
  const url = URL.parse(value);
  if (!url || !["pbs.org", "www.pbs.org"].includes(url.hostname) ||
      !isPublisherUrl(value, { httpsOnly: true }) ||
      !new RegExp(`^/newshour/${section}/[a-z0-9-]+/?$`).test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const france24Path = (value, section) => {
  const url = URL.parse(value);
  if (url?.hostname !== "www.france24.com" || !isPublisherUrl(value, { httpsOnly: true }) ||
      !new RegExp(`^/en/${section}/[0-9]{8}-[a-z0-9-]+/?$`).test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const hillArticlePath = (value) => {
  const url = URL.parse(value);
  if (!url || !["thehill.com", "www.thehill.com"].includes(url.hostname) ||
      !isPublisherUrl(value, { httpsOnly: true }) ||
      !/^\/(?:[a-z0-9-]+\/)+\d+-[a-z0-9-]+\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const cnnArticlePath = (value) => {
  const url = URL.parse(value);
  if (!url || !CNN_ARTICLE_HOSTS.has(url.hostname) ||
      !isPublisherUrl(value, { httpsOnly: true }) ||
      !/^\/\d{4}\/\d{2}\/\d{2}\/(?:[a-z0-9-]+\/)+[a-z0-9-]+(?:\/index\.html)?\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/(?:\/index\.html)?\/?$/, "");
};

const axiosArticlePath = (value) => {
  const url = URL.parse(value);
  if (!url || !["axios.com", "www.axios.com"].includes(url.hostname) ||
      !isPublisherUrl(value, { httpsOnly: true }) ||
      !/^\/\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]+\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const apArticlePath = (value) => {
  const url = URL.parse(value);
  if (!url || !["apnews.com", "www.apnews.com"].includes(url.hostname) ||
      !isPublisherUrl(value, { httpsOnly: true }) ||
      !/^\/article\/(?:[a-z0-9-]+-)?[a-f0-9]{32}\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const canadianPressWorld = value => {
  const url = URL.parse(value);
  return ["www.thecanadianpressnews.ca", "thecanadianpressnews.ca"].includes(url?.hostname) &&
    url.pathname.startsWith("/world/");
};

const newsdayWireSlug = (url, thumbnail) => isGenericCover(thumbnail, url) &&
  /^https:\/\/www\.newsday\.com\/news\/nation\/((?:[a-z0-9]+-){3,}[a-z0-9]+)-[a-z0-9]{6}\/?(?:[?#].*)?$/.exec(url)?.[1];

const publisherBudgetUrl = (url, thumbnail) => {
  if (publisherCards.isUsNewsWorld(url)) return "https://www.reuters.com";
  if (bbcArticlePath(url)) return "https://www.bbc.com";
  if (URL.parse(url)?.hostname === "wapo.st") return "https://www.washingtonpost.com";
  return canadianPressWorld(url) || newsdayWireSlug(url, thumbnail) ? "https://apnews.com" : whmiFoxUrl(url) || url;
};

// Keep the complete wire headline and publication time alongside the AP image.
const apWireStories = (xml, stories = new Map()) => {
  const markup = xml.replace(/<!--[^]*?-->|<!\[CDATA\[[^]*?\]\]>/g, "");
  for (const [item] of markup.matchAll(/<item\b[^>]*>[^]*?<\/item\s*>/gi)) {
    const title = decodeHtml(item.match(/<title>([^<]+)<\/title>/i)?.[1] || "").trim();
    if (!title) continue;
    const key = "wire:" + title;
    const duplicate = stories.has(key);
    stories.set(key, null);
    if (duplicate || !/<description>[^<]*\(AP\)/i.test(item) ||
        item.match(/<title>/gi)?.length !== 1 || item.match(/<pubDate>/gi)?.length !== 1 ||
        item.match(/<link>/gi)?.length !== 1 || item.match(/<media:content\b/gi)?.length !== 1) continue;
    const published = Date.parse(item.match(/<pubDate>([^<]+)<\/pubDate>/i)?.[1]);
    const images = publisherFeedImages(item, { articlePath: apArticlePath, imageHost: "ic-cdn.flipboard.com" });
    if (!Number.isFinite(published) || images.size !== 1) continue;
    const [[article, image]] = images;
    stories.set(key, { published, image, article });
  }
  return stories;
};

const apWireCover = async (data, url, load, newsdaySlug) => {
  const { title, created_utc: created } = data;
  if (!isPublisherUrl(url, { httpsOnly: true }) || !Number.isFinite(created) ||
      typeof title !== "string" || title.length < 50 || title.trim().split(/\s+/).length < 8) return "";
  if (!newsdaySlug) {
    const slug = URL.parse(url).pathname.match(/^\/world\/([a-z0-9-]+)\/article_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.html$/)?.[1];
    if (!slug || slug !== title.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")) return "";
  }
  const stories = await load(newsdaySlug
    ? { url: AP_TOP_STORIES_FEED, articlePath: apArticlePath, imageHost: "ic-cdn.flipboard.com" }
    : { url: AP_INTERNATIONAL_FEED, parse: apWireStories });
  const story = stories?.get("wire:" + title);
  if (!story || (newsdaySlug && story.article.replace(/-[a-f0-9]{32}$/, "") !== "/article/" + newsdaySlug)) return "";
  const age = created * 1000 - story.published;
  return age >= 0 && age <= 24 * 60 * 60 * 1000 ? story.image : "";
};

const investingStockPath = value =>
  /^https:\/\/www\.investing\.com(\/news\/stock-market-news\/[\w-]+-\d{7})$/.exec(value)?.[1];

const independentPoliticsPath = value =>
  /^(?:http:\/\/independent\.co\.uk|https:\/\/www\.independent\.co\.uk)(\/news\/world\/americas\/us-politics\/[a-z0-9-]+-b\d{7}\.html)$/.exec(value)?.[1];

const scmpArticlePath = prefix => value => {
  const url = URL.parse(value);
  if (!url || !["scmp.com", "www.scmp.com"].includes(url.hostname) ||
      !isPublisherUrl(value, { httpsOnly: true }) ||
      !url.pathname.startsWith(prefix) ||
      !/^(?:[a-z0-9-]+\/)*article\/\d+\/[a-z0-9-]+\/?$/.test(url.pathname.slice(prefix.length))) return "";
  return url.pathname.replace(/\/$/, "");
};

const cbcArticlePath = (value, section) => {
  const url = URL.parse(value);
  if (!url || !["cbc.ca", "www.cbc.ca"].includes(url.hostname) ||
      !isPublisherUrl(value, { httpsOnly: true }) ||
      !new RegExp(`^/news/${section}/[a-z0-9-]+-\\d+\\.\\d+/?$`).test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const atlanticArticlePath = (value) => {
  const url = URL.parse(value);
  if (!url || !["theatlantic.com", "www.theatlantic.com"].includes(url.hostname) ||
      !isPublisherUrl(value, { httpsOnly: true }) ||
      !/^\/[a-z0-9-]+\/\d{4}\/\d{2}\/[a-z0-9-]+\/\d+\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const fiveNewsArticlePath = (value) => {
  const url = URL.parse(value);
  if (!url || !["5newsonline.com", "www.5newsonline.com"].includes(url.hostname) ||
      !isPublisherUrl(value, { httpsOnly: true }) ||
      !/^\/article\/news\/(?:[a-z0-9-]+\/)+527-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const wzzmArticlePath = value => {
  const url = URL.parse(value);
  if (url?.origin !== "https://www.wzzm13.com" || url.username || url.password ||
      !/^\/article\/news\/(?:[a-z0-9-]+\/)+69-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const skyNewsPath = value => {
  const url = URL.parse(value);
  if (url?.origin !== "https://news.sky.com" || url.username || url.password ||
      !/^\/story\/[a-z0-9-]+-\d{8}\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const iltaSanomatId = value => {
  const url = URL.parse(value);
  if (url?.origin !== "https://www.is.fi" || url.username || url.password) return "";
  return url.pathname.match(/^\/kotimaa\/art-(\d{13})\.html$/)?.[1] || "";
};

const scienceNewsPath = value => {
  const url = URL.parse(value);
  if (url?.origin !== "https://www.sciencenews.org" || url.username || url.password ||
      !/^\/article\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const wsjPath = value => {
  const url = URL.parse(value);
  if (url?.origin !== "https://www.wsj.com" || url.username || url.password ||
      !/^\/(?:world|finance)\/(?:[a-z0-9-]+\/)*[a-z0-9-]+-[a-f0-9]{8}\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

const washingtonTimesPath = value => {
  const url = URL.parse(value);
  if (url?.origin !== "https://www.washingtontimes.com" || url.username || url.password ||
      !/^\/news\/\d{4}\/(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\/\d{1,2}\/[a-z0-9-]+\/?$/.test(url.pathname)) return "";
  return url.pathname.replace(/\/$/, "");
};

// Updated headlines change the slug. The publication date and article ID stay fixed.
const moscowTimesPath = value => {
  const url = URL.parse(value);
  if (url?.origin !== "https://www.themoscowtimes.com" || url.username || url.password || url.hash ||
      [...url.searchParams.keys()].some(key => !key.startsWith("utm_"))) return "";
  const path = url.pathname.match(/^\/(\d{4}\/(?:0[1-9]|1[0-2])\/(?:0[1-9]|[12]\d|3[01]))\/[a-z0-9-]+-(a\d+)\/?$/);
  return path ? path[1] + "/" + path[2] : "";
};

const moscowTimesImage = (item, article) => {
  const [year, , , id] = article.split("/");
  const guid = item.match(/<guid\b[^>]*>([^<]+)<\/guid>/i)?.[1]?.trim();
  const media = item.match(/<media:content\b[^>]*>/gi);
  const thumbs = item.match(/<media:thumbnail\b[^>]*>/gi);
  if (guid !== `tag:themoscowtimes.com,${year}:en/${id}` || item.match(/<guid\b/gi)?.length !== 1 ||
      media?.length !== 1 || thumbs?.length !== 1 || /<media:restriction\b/i.test(item) ||
      [media[0], thumbs[0]].some(tag => tag.match(/\surl\s*=/gi)?.length !== 1 || !tag.endsWith("/>"))) return "";
  const { url, type, medium, width, height } = parseAttributes(media[0]);
  const thumb = parseAttributes(thumbs[0]);
  const extension = url?.match(/^https:\/\/static\.themoscowtimes\.com\/image\/og\/[a-f0-9]{2}\/[\w.-]+\.(jpe?g|webp)$/i)?.[1];
  if (!extension || type !== (/^webp$/i.test(extension) ? "image/webp" : "image/jpeg") ||
      medium !== "image" || !(Number(width) > 320) || !(Number(height) > 0) ||
      thumb.url !== url || thumb.width !== width || thumb.height !== height) return "";
  return url;
};

const SCHEDULED_PUBLISHER_FEEDS = [
  { url: "https://www.investing.com/rss/news_25.rss", articlePath: investingStockPath,
    imageHost: "content-media.investing.com", enclosurePath: "/" },
  { url: "https://feeds.bbci.co.uk/news/uk/rss.xml", articlePath: bbcUkPath },
  { url: "https://www.themoscowtimes.com/rss/news", articlePath: moscowTimesPath, useF5Agent: true },
  { url: "https://www.washingtontimes.com/rss/headlines/news/politics/", articlePath: washingtonTimesPath,
    subreddit: "politics", feedOnly: true, imageHost: "twt-thumbs.washtimes.com", enclosurePath: "/media/image/" },
  { url: "https://feeds.content.dowjones.io/public/rss/RSSWorldNews", articlePath: wsjPath,
    imageHost: "images.wsj.net", feedOnly: true },
  { url: "https://www.sciencenews.org/feed", articlePath: scienceNewsPath, feedOnly: true,
    imageHost: "media.sciencenews.org", enclosurePath: "/wp-content/uploads/sites/2/" },
  { url: "https://www.is.fi/rss/kotimaa.xml", articlePath: iltaSanomatId, feedOnly: true,
    imageHost: "images.sanoma-sndp.fi", enclosurePath: "/" },
  { url: "https://feeds.skynews.com/feeds/rss/world.xml", articlePath: skyNewsPath, feedOnly: true,
    imageHost: "e3.365dm.com", enclosurePath: "/" },
  { url: "https://rss.politico.com/white-house.xml", articlePath: politicoPath, imageHost: "static.politico.com", feedOnly: true },
  { url: "https://feeds.feedburner.com/fastcompany/headlines", articlePath: fastCompanyPath, imageHost: "images.fastcompany.com" },
  { url: "https://www.al.com/arc/outboundfeeds/rss/?outputType=xml", articlePath: alNewsPath, imageHost: "www.al.com" },
  { url: "https://www.silive.com/arc/outboundfeeds/rss/?outputType=xml", articlePath: siLivePath, imageHost: "www.silive.com", feedOnly: true },
  { url: "https://www.nbcnewyork.com/?rss=y", articlePath: nbcNewYorkPath, imageHost: "media.nbcnewyork.com" },
  { url: "https://www.wzzm13.com/feeds/syndication/rss/news", articlePath: wzzmArticlePath,
    imageHost: "media.tegna-media.com", enclosurePath: "/assets/WZZM/images/" },
  { url: "https://www.5newsonline.com/feeds/syndication/rss/news", articlePath: fiveNewsArticlePath,
    imageHost: "media.tegna-media.com", enclosurePath: "/assets/KFSM/images/" },
  { url: ATLANTIC_FEED, articlePath: atlanticArticlePath, imageHost: "cdn.theatlantic.com", atom: true },
  ...["politics", "nation", "world"].map(section => ({
    url: PBS_RSS_BASE + section, articlePath: value => pbsArticlePath(value, section), imageHost: "d3i6fh83elv35t.cloudfront.net",
    feedOnly: section === "world",
  })),
  { url: HILL_PARTNER_FEED, articlePath: hillArticlePath, imageHost: "thehill.com", enclosurePath: "/wp-content/uploads/" },
  ...["americas", "europe"].map(section => ({
    url: "https://www.france24.com/en/" + section + "/rss", articlePath: value => france24Path(value, section),
    feedOnly: true, useF5Agent: true, imageHost: FRANCE24_IMAGE_HOST, enclosurePath: "/media/display/",
  })),
  { url: CNN_PARTNER_FEED, articlePath: cnnArticlePath, imageHost: "media.cnn.com" },
  { url: AXIOS_TOP_FEED, articlePath: axiosArticlePath, imageHost: "images.axios.com" },
  { url: AP_US_NEWS_FEED, articlePath: apArticlePath, imageHost: "ic-cdn.flipboard.com", subreddit: "news" },
  { url: AP_TOP_STORIES_FEED, articlePath: apArticlePath, imageHost: "ic-cdn.flipboard.com", subreddit: "worldnews" },
  { url: AP_POLITICS_FEED, articlePath: apArticlePath, imageHost: "ic-cdn.flipboard.com", subreddit: "politics" },
  { url: "https://www.news18.com/commonfeeds/v1/eng/rss/world.xml", articlePath: news18WorldPath,
    imageHost: "images.news18.com", feedOnly: true },
  { url: SCMP_CHINA_FEED, articlePath: scmpArticlePath("/news/china/"), imageHost: "cdn.i-scmp.com", feedOnly: true },
  { url: SCMP_CHINA_ECONOMY_FEED, articlePath: scmpArticlePath("/economy/china-economy/"),
    imageHost: "cdn.i-scmp.com", feedOnly: true },
  { url: SCMP_WORLD_FEED, articlePath: scmpArticlePath("/news/world/"), imageHost: "cdn.i-scmp.com" },
  ...Array.from(NYT_SECTION_FEEDS, ([section, name]) => ({
    url: `${NYT_RSS_BASE}${name}.xml`,
    articlePath: nytSectionArticlePath(section), imageHost: "static01.nyt.com", feedOnly: ["business", "world", "arts", "movies", "opinion"].includes(section),
  })),
  { url: "https://theintercept.com/feed/", articlePath: interceptArticlePath, imageHost: "theintercept.com" },
  { url: LGBTQ_NATION_FEED, articlePath: lgbtqNationArticlePath, imageHost: "lgbtqnation-wp.b-cdn.net", enclosurePath: "/assets/" },
  { url: KANSAS_REFLECTOR_FEED, articlePath: datedArticlePath("kansasreflector.com"), imageHost: "kansasreflector.com", featuredImagePath: "/wp-content/uploads/" },
  { url: "https://ohiocapitaljournal.com/feed/localFeed", articlePath: ohioCapitalJournalPath, useF5Agent: true,
    imageHost: "ohiocapitaljournal.com", featuredImagePath: "/wp-content/uploads/" },
  { url: "https://lawandcrime.com/feed/", articlePath: lawCrimePath, feedOnly: true,
    featuredImagePath: "/lc/cnt/uploads/" },
  { url: "https://upolitics.com/feed/", articlePath: uPoliticsPath, timeoutMs: 2000,
    imageHost: "upolitics.com", featuredImagePath: "/wp-content/uploads/" },
  { url: KFOR_ORIGIN + "/news/local/feed/", articlePath: kforLocalPath,
    imageHost: "kfor.com", enclosurePath: "/wp-content/uploads/sites/3/" },
  { url: KXAN_ORIGIN + "/investigations/feed/", articlePath: kxanInvestigationsPath,
    imageHost: "www.kxan.com", enclosurePath: "/wp-content/uploads/sites/40/" },
  { url: EL_PASO_MATTERS_ORIGIN + "/feed/", articlePath: elPasoMattersPath,
    imageHost: "i0.wp.com", featuredImagePath: "/elpasomatters.org/wp-content/uploads/" },
  { url: "https://nativenewsonline.net/feed/", articlePath: nativeNewsPath, feedOnly: true,
    imageHost: "i0.wp.com", featuredImagePath: "/nativenewsonline.net/wp-content/uploads/" },
  { url: "https://whowhatwhy.org/feed/", articlePath: whoWhatWhyPath, feedOnly: true, imageInDescription: true,
    imageHost: "whowhatwhy.org", featuredImagePath: "/wp-content/uploads/" },
  { url: "https://mississippitoday.org/feed/", articlePath: mississippiTodayPath, feedOnly: true,
    imageHost: "cdn.mississippitoday.org", featuredImagePath: "/uploads/" },
  { url: "https://euromaidanpress.com/feed/", articlePath: euromaidanPath,
    imageHost: "euromaidanpress.com", featuredImagePath: "/wp-content/uploads/" },
  { url: "https://www.cbc.ca/webfeed/rss/rss-canada-britishcolumbia", articlePath: value => cbcArticlePath(value, "canada/british-columbia"),
    imageHost: "i.cbc.ca", featuredImagePath: "/ais/", imageInDescription: true, timeoutMs: CBC_FEED_TIMEOUT_MS },
  { url: "https://rss.cbc.ca/lineup/world.xml", articlePath: value => cbcArticlePath(value, "world"),
    imageHost: "i.cbc.ca", featuredImagePath: "/ais/", imageInDescription: true, timeoutMs: CBC_FEED_TIMEOUT_MS },
  { url: "https://rss.cbc.ca/lineup/politics.xml", articlePath: value => cbcArticlePath(value, "politics"),
    imageHost: "i.cbc.ca", featuredImagePath: "/ais/", imageInDescription: true, timeoutMs: CBC_FEED_TIMEOUT_MS },
  { url: "https://rss.cbc.ca/lineup/health.xml", articlePath: value => cbcArticlePath(value, "investigates"),
    imageHost: "i.cbc.ca", featuredImagePath: "/ais/", imageInDescription: true, timeoutMs: CBC_FEED_TIMEOUT_MS },
  { url: "https://rss.cbc.ca/lineup/business.xml", articlePath: value => cbcArticlePath(value, "business"),
    imageHost: "i.cbc.ca", featuredImagePath: "/ais/", imageInDescription: true, timeoutMs: CBC_FEED_TIMEOUT_MS },
];

const publisherEnclosureImage = (item, imageHost, enclosurePath) => {
  for (const [tag] of item.matchAll(/<enclosure\b[^>]*>/gi)) {
    const { url, type } = parseAttributes(tag);
    const image = URL.parse(url);
    if (image?.hostname === imageHost && image.pathname.startsWith(enclosurePath) &&
        /^image\/(?:jpeg|png|webp)$/i.test(type) && isPublisherUrl(url, { httpsOnly: true })) return image.href;
  }
  return "";
};

const isSinglePhotoEnclosure = (item, image, { enclosurePath, articlePath }, article) => {
  if (!image) return false;
  const tags = item.match(/<enclosure\b[^>]*>/gi);
  if (tags?.length !== 1 || !/^<enclosure(?:\s+(?:url|type|length)\s*=\s*(?:"[^"]*"|'[^']*')){3}\s*\/>$/i.test(tags[0])) return false;
  const { url, type, length } = parseAttributes(tags[0]);
  if (image !== url || !/^[1-9]\d*$/.test(length)) return false;
  if (articlePath === wzzmArticlePath) {
    const guid = item.match(/<guid\b[^>]*>([^<]+)<\/guid>/i)?.[1]?.trim();
    return item.match(/<guid\b/gi)?.length === 1 && article.endsWith("/69-" + guid) && type === "image/jpeg" &&
      /^https:\/\/media\.tegna-media\.com\/assets\/WZZM\/images\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?:\/\d{8}T\d{6})?\/\1_750x422\.jpg$/.test(image);
  }
  if (articlePath === investingStockPath) {
    return type === "image/jpeg" && /^https:\/\/content-media\.investing\.com\/(?:news|trkd-images)\/[\w-]+\.jpg$/.test(image);
  }
  const rendition = new URL(image);
  const width = rendition.search.match(/^\?w=([1-9]\d{2,3})$/)?.[1];
  const extension = rendition.pathname.slice(enclosurePath.length)
    .match(/^\d{4}\/(?:0[1-9]|1[0-2])\/[\w.-]+\.(jpe?g|png)$/i)?.[1]?.toLowerCase();
  return !rendition.hash && Number(width) >= 320 &&
    !!extension && type === (extension === "png" ? "image/png" : "image/jpeg");
};

const lawCrimePhoto = (html, path) => {
  const lead = html?.match(/^\s*(<div\b[^>]*>)\s*(<img\b[^>]*>)/i);
  if (!lead) return "";
  const wrapper = parseAttributes(lead[1]);
  const id = wrapper.id?.match(/^attachment_(\d+)$/)?.[1];
  const { src, width, class: classes } = parseAttributes(lead[2]);
  const names = classes?.split(/\s+/);
  if (!id || !wrapper.class?.split(/\s+/).includes("wp-caption") ||
      !names?.includes("size-full") || !names.includes("wp-image-" + id)) return "";
  const image = URL.parse(src);
  return Number(width) >= 320 && image && /^am2[1-4]\.mediaite\.com$/.test(image.hostname) &&
    isPublisherUrl(src, { httpsOnly: true }) && image.pathname.startsWith(path) &&
    /^\d{4}\/\d{2}\/[^/]+\.(?:jpe?g|webp|png)$/i.test(image.pathname.slice(path.length)) ? image.href : "";
};

// WordPress adds dimensions to resized copies of the featured upload.
const ohioUpload = url => url && !url.search && !url.hash &&
  /^\/wp-content\/uploads\/\d{4}\/(?:0[1-9]|1[0-2])\/[\w.-]+\.(?:jpe?g|png|webp)$/i.test(url.pathname)
  ? url.pathname.replace(/-\d+x\d+(?=\.[^.]+$)/, "") : "";

const publisherFeaturedImage = (content, { imageHost, featuredImagePath: path, imageInDescription, articlePath }) => {
  const html = content.match(/^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/)?.[1];
  if (articlePath === lawCrimePath) return lawCrimePhoto(html, path);
  if (articlePath === uPoliticsPath) {
    const lead = html?.match(/^\s*<div\b[^>]*>\s*(<img\b[^>]*>)\s*<\/div>/i);
    if (!lead) return "";
    const { src, width } = parseAttributes(lead[1]);
    const prefix = "https://" + imageHost + path;
    return /^\d+$/.test(width) && Number(width) >= 320 && src?.startsWith(prefix) &&
      /^\d{4}\/(?:0[1-9]|1[0-2])\/[\w.-]+\.(?:jpe?g|webp|png)$/i.test(src.slice(prefix.length)) ? src : "";
  }
  const wordpress = imageHost === "euromaidanpress.com";
  const leadingImage = wordpress ? /^\s*<p>\s*(<img\b[^>]*>)/i :
    imageInDescription ? /^\s*(<img\b[^>]*>)/i : /^\s*<figure\b[^>]*>\s*(<img\b[^>]*>)/i;
  const tag = html?.match(leadingImage)?.[1];
  if (!tag) return "";
  const { src, srcset, width, class: classes } = parseAttributes(tag);
  if (articlePath === whoWhatWhyPath) {
    const names = classes?.split(/\s+/);
    const image = URL.parse(src);
    return names?.includes("webfeedsFeaturedVisual") && names.includes("wp-post-image") &&
      /^\d+$/.test(width) && Number(width) >= 320 && image?.hostname === imageHost && isPublisherUrl(src, { httpsOnly: true }) &&
      image.pathname.startsWith(path) && /^\d{4}\/\d{2}\/[^/]+\.(?:jpe?g|webp|png)$/i.test(image.pathname.slice(path.length))
      ? image.href : "";
  }
  const wordpressCdn = imageHost === "i0.wp.com";
  const ohio = articlePath === ohioCapitalJournalPath;
  const checkOriginal = wordpressCdn || articlePath === mississippiTodayPath || ohio;
  if ((wordpress || checkOriginal) && !classes?.split(/\s+/).includes("wp-post-image")) return "";
  const original = checkOriginal && URL.parse(src);
  if (checkOriginal && (original?.hostname !== imageHost || !isPublisherUrl(src, { httpsOnly: true }) ||
      !original.pathname.startsWith(path) || !/\.(?:jpe?g|webp|png)$/i.test(original.pathname))) return "";
  if (ohio && !ohioUpload(original)) return "";
  if (articlePath === elPasoMattersPath) {
    if (original.hash || !/^\d+$/.test(width) || Number(width) < 320 ||
        !/^\d{4}\/(?:0[1-9]|1[0-2])\/[\w.-]+\.(?:jpe?g|webp|png)$/i.test(original.pathname.slice(path.length))) return "";
    // The proxy embeds the publisher's original uploads path. Measure the original on the publisher host.
    return EL_PASO_MATTERS_ORIGIN + original.pathname.slice("/elpasomatters.org".length);
  }
  const candidates = [...(srcset || "").matchAll(/([^\s,]+)\s+(\d+)w\s*(?:,|$)/g)]
    .map(([, url, size]) => ({ url, width: Number(size) }));
  candidates.push({ url: src, width: Number(width) });
  candidates.sort((a, b) => b.width - a.width);
  for (const candidate of candidates) {
    const url = URL.parse(candidate.url);
    if (ohio && ohioUpload(url) !== ohioUpload(original)) continue;
    if (wordpressCdn && url?.pathname !== original.pathname) continue;
    if (articlePath === mississippiTodayPath && !/\.(?:jpe?g|webp|png)$/i.test(url?.pathname)) continue;
    if (candidate.width >= 320 && url?.hostname === imageHost && url.pathname.startsWith(path) &&
        isPublisherUrl(candidate.url, { httpsOnly: true })) return url.href;
  }
  return "";
};

const publisherFeedImages = (xml, feed) => {
  const { articlePath, imageHost, enclosurePath, featuredImagePath, imageInDescription, atom } = feed;
  const images = new Map();
  // Keep offsets for feeds that wrap their featured image in CDATA.
  const markup = xml.replace(/<!--[^]*?-->|<!\[CDATA\[[^]*?\]\]>/g, block => {
    // The Washington Times and News18 wrap both the link and GUID in CDATA.
    if ((articlePath === washingtonTimesPath || articlePath === news18WorldPath) && block.startsWith("<![CDATA[")) {
      const value = block.slice(9, -3).trim();
      return !/[<>]/.test(value) && articlePath(value) ? value : "";
    }
    return featuredImagePath ? " ".repeat(block.length) : "";
  });
  const nytWorld = feed.url === NYT_RSS_BASE + "World.xml" && /<\/channel\s*>\s*<\/rss\s*>\s*$/i.test(markup);
  const strictItems = nytWorld || feed.url === SCMP_CHINA_FEED || feed.url === SCMP_CHINA_ECONOMY_FEED ||
    articlePath === news18WorldPath ||
    articlePath === kforLocalPath || articlePath === kxanInvestigationsPath || articlePath === moscowTimesPath ||
    articlePath === independentPoliticsPath || articlePath === bbcUkPath || articlePath === investingStockPath || articlePath === wzzmArticlePath;
  if ((articlePath === elPasoMattersPath || strictItems) &&
      !/<\/channel\s*>\s*<\/rss\s*>\s*$/i.test(markup)) return images;
  if (strictItems &&
      markup.match(/<item\b/gi)?.length !== markup.match(/<\/item\s*>/gi)?.length) return images;
  const entry = atom ? /<entry\b[^>]*>([\s\S]*?)<\/entry\s*>/dgi : /<item\b[^>]*>([\s\S]*?)<\/item\s*>/dgi;
  for (const match of markup.matchAll(entry)) {
    const [, item] = match;
    if (strictItems && /<item\b/i.test(item)) return new Map();
    if ((strictItems || [iltaSanomatId, scienceNewsPath, wsjPath, washingtonTimesPath,
      calMattersPath, euromaidanPath, elPasoMattersPath, uPoliticsPath, ohioCapitalJournalPath].includes(articlePath)) &&
        item.match(/<link\b/gi)?.length !== 1) {
      // A second link can also make an otherwise valid item ambiguous.
      for (const [, value] of item.matchAll(/<link\b[^>]*>([^<]+)<\/link\s*>/gi)) {
        const id = articlePath(decodeHtml(value.trim()));
        if (id) images.set(id, "");
      }
      continue;
    }
    const link = atom
      ? Array.from(item.matchAll(/<link\b[^>]*>/gi), ([tag]) => parseAttributes(tag))
        .find(({ rel, type }) => rel === "alternate" && type === "text/html")?.href
      : item.match(/<link\s*>([^<>]+)<\/link\s*>/i)?.[1]?.trim();
    const article = link && articlePath(decodeHtml(link));
    if (!article) continue;
    if (nytWorld) nytWorldAlias(item, article, link, images);
    if (strictItems || [iltaSanomatId, skyNewsPath, scienceNewsPath, wsjPath, washingtonTimesPath].includes(articlePath) ||
        feed.url === AP_SPORTS_FEED ||
        imageHost === FRANCE24_IMAGE_HOST || feed.url === PBS_RSS_BASE + "world") {
      const duplicate = images.has(article);
      images.set(article, "");
      if (duplicate || item.match(/<link\s*>/gi)?.length !== 1) continue;
    }
    if (articlePath === news18WorldPath) {
      const guid = item.match(/<guid>([^<]+)<\/guid>/i)?.[1]?.trim();
      const tags = item.match(/<media:content\b[^>]*>/gi);
      if (link !== "https://www.news18.com" + article || guid !== link ||
          item.match(/<guid\b/gi)?.length !== 1 || tags?.length !== 1) continue;
      const { url, medium, width } = parseAttributes(tags[0]);
      if (medium === "image" && Number(width) >= 320 &&
          /^https:\/\/images\.news18\.com\/ibnlive\/uploads\/\d{4}\/\d{2}\/[\w.-]+\.(?:jpe?g|png)$/i.test(url)) images.set(article, url);
      continue;
    }
    if (articlePath === bbcUkPath) {
      const canonical = "https://www.bbc.co.uk" + article;
      const guid = item.match(/<guid\b[^>]*>([^<>]+)<\/guid>/i)?.[1]?.trim();
      const tags = item.match(/<media:thumbnail\b[^>]*>/gi);
      if (decodeHtml(link) !== canonical + "?at_medium=RSS&at_campaign=rss" ||
          item.match(/<guid\b/gi)?.length !== 1 || guid !== canonical + "#0" || tags?.length !== 1) continue;
      const { url, width, height } = parseAttributes(tags[0]);
      if (width !== "240" || !["134", "135"].includes(height) ||
          !/^https:\/\/ichef\.bbci\.co\.uk\/ace\/standard\/240\/cpsprodpb\/[a-f0-9]+\/live\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.jpg$/.test(url)) continue;
      images.set(article, url.replace("/standard/240/", "/standard/1024/"));
      continue;
    }
    if (articlePath === independentPoliticsPath) {
      const guid = item.match(/<guid\b[^>]*>(b\d{7})<\/guid>/i)?.[1];
      const tags = item.match(/<media:content\b[^>]*>/gi);
      if (link !== "https://www.independent.co.uk" + article || item.match(/<guid\b/gi)?.length !== 1 ||
          !guid || !article.endsWith("-" + guid + ".html") || tags?.length !== 1) continue;
      const { url, medium } = parseAttributes(tags[0]);
      if (medium === "image" && /^https:\/\/static\.independent\.co\.uk\/\d{4}(?:\/\d{2}){3,4}\/[\w.-]+\?/.test(url) &&
          imageUrlWidth(url) > 320) images.set(article, url);
      continue;
    }
    if (articlePath === moscowTimesPath) {
      images.set(article, moscowTimesImage(item, article));
      continue;
    }
    if (enclosurePath) {
      const image = publisherEnclosureImage(item, imageHost, enclosurePath);
      if ([kforLocalPath, kxanInvestigationsPath, investingStockPath, wzzmArticlePath].includes(articlePath) &&
          !isSinglePhotoEnclosure(item, image, feed, article)) continue;
      if (articlePath === washingtonTimesPath) {
        const guid = item.match(/<guid\b[^>]*>([^<]+)<\/guid>/i)?.[1];
        const enclosures = item.match(/<enclosure\b[^>]*>/gi);
        const media = item.match(/<media:content\b[^>]*>/gi);
        if (item.match(/<guid\b/gi)?.length !== 1 || washingtonTimesPath(decodeHtml(guid?.trim() || "")) !== article ||
            enclosures?.length !== 1 || media?.length !== 1 || parseAttributes(enclosures[0]).type !== "image/jpeg") continue;
        const { url, medium, width, height } = parseAttributes(media[0]);
        const size = image.match(/^https:\/\/twt-thumbs\.washtimes\.com\/media\/image\/\d{4}\/\d{2}\/\d{2}\/[\w.-]+_s(\d+)x(\d+)\.jpg\?[a-f0-9]{40}$/);
        if (!size || url !== image || medium !== "image" || width !== size[1] || height !== size[2] ||
            Number(width) <= 320 || !Number(height)) continue;
      }
      if (articlePath === scienceNewsPath) {
        const enclosures = item.match(/<enclosure\b[^>]*>/gi);
        const thumbnails = item.match(/<media:thumbnail\b[^>]*>/gi);
        if (!image || enclosures?.length !== 1 || thumbnails?.length !== 1) continue;
        const enclosure = parseAttributes(enclosures[0]);
        const photo = new URL(image);
        if (enclosure.type !== "image/jpeg" || enclosure.url !== image || parseAttributes(thumbnails[0]).url !== image ||
            photo.search !== "?w=800" || photo.hash ||
            !/^\d{4}\/(?:0[1-9]|1[0-2])\/[\w-]+\.jpg$/.test(photo.pathname.slice(enclosurePath.length))) continue;
      }
      if (articlePath === iltaSanomatId) {
        const guid = item.match(/<guid\b[^>]*>([^<]+)<\/guid>/i)?.[1]?.trim();
        const enclosures = item.match(/<enclosure\b[^>]*>/gi);
        if (item.match(/<guid\b/gi)?.length !== 1 || guid !== "is-" + article ||
            enclosures?.length !== 1 || parseAttributes(enclosures[0]).type !== "image/jpeg" ||
            !/^https:\/\/images\.sanoma-sndp\.fi\/[a-f0-9]{32}\/normal\/1440\.jpg$/.test(image)) continue;
      }
      if (articlePath === skyNewsPath) {
        const guid = item.match(/<guid\b[^>]*>([^<]+)<\/guid>/i)?.[1];
        const enclosures = item.match(/<enclosure\b[^>]*>/gi);
        const thumbnails = item.match(/<media:thumbnail\b[^>]*>/gi);
        const media = item.match(/<media:content\b[^>]*>/gi);
        if (item.match(/<link\b/gi)?.length !== 1 || item.match(/<guid\b/gi)?.length !== 1 ||
            !guid || skyNewsPath(decodeHtml(guid.trim())) !== article ||
            enclosures?.length !== 1 || thumbnails?.length !== 1 || media?.length !== 1 ||
            !/^https:\/\/e3\.365dm\.com\/\d{2}\/\d{2}\/1920x1080\/skynews-[\w-]+_\d{7}\.jpg(?:\?\d+)?$/.test(image)) continue;
        const thumb = parseAttributes(thumbnails[0]);
        const content = parseAttributes(media[0]);
        if (thumb.url !== image || thumb.width !== "1920" || thumb.height !== "1080" ||
            content.url !== image || content.type !== "image/jpeg" ||
            parseAttributes(enclosures[0]).type !== "image/jpeg") continue;
      }
      if (imageHost === FRANCE24_IMAGE_HOST) {
        const thumbnails = item.match(/<media:thumbnail\b[^>]*>/gi);
        if (!image || item.match(/<enclosure\b/gi)?.length !== 1 || thumbnails?.length !== 1 ||
            parseAttributes(thumbnails[0]).url !== image ||
            !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\/w:1024\/p:16x9\/[^/]+\.(?:jpe?g|png)$/i.test(
              new URL(image).pathname.slice(enclosurePath.length))) continue;
      }
      if (image) images.set(article, image);
      continue;
    }
    if (featuredImagePath) {
      if ([nativeNewsPath, lawCrimePath, whoWhatWhyPath, mississippiTodayPath, calMattersPath,
        euromaidanPath, elPasoMattersPath, uPoliticsPath, ohioCapitalJournalPath].includes(articlePath)) {
        const duplicate = images.has(article);
        images.set(article, "");
        if (duplicate || item.match(/<link\s*>/gi)?.length !== 1) continue;
      }
      const element = imageInDescription ? /<description\b[^>]*>(\s*)<\/description\s*>/di :
        /<content:encoded\b[^>]*>(\s*)<\/content:encoded\s*>/di;
      const content = element.exec(item);
      if (!content || ([elPasoMattersPath, ohioCapitalJournalPath].includes(articlePath) &&
          item.match(/<content:encoded\b/gi)?.length !== 1)) continue;
      const [start, end] = content.indices[1];
      const offset = match.indices[1][0];
      const image = publisherFeaturedImage(xml.slice(offset + start, offset + end), feed);
      if (articlePath === uPoliticsPath) {
        // The feed exceeds the read limit. Use only complete entries with the same lead in both fields.
        if (!image || item.match(/<content:encoded\b/gi)?.length !== 1 || item.match(/<description\b/gi)?.length !== 1) continue;
        const description = /<description\b[^>]*>(\s*)<\/description\s*>/di.exec(item);
        if (!description) continue;
        const [from, to] = description.indices[1];
        if (publisherFeaturedImage(xml.slice(offset + from, offset + to), feed) !== image) continue;
      }
      if (image) images.set(article, image);
      continue;
    }
    if (articlePath === politicoPath) {
      const media = item.match(/<media:content\b[^>]*>/gi);
      const thumbnails = item.match(/<media:thumbnail\b[^>]*>/gi);
      if (media?.length !== 1 || thumbnails?.length !== 1 || item.match(/<link\s*>/gi)?.length !== 1) continue;
      const { type, url } = parseAttributes(media[0]);
      const image = URL.parse(url);
      if (parseAttributes(thumbnails[0]).url !== url || image?.hostname !== imageHost ||
          !isPublisherUrl(url, { httpsOnly: true }) || /politico-cms-shared-graphic/i.test(image.pathname)) continue;
      const asset = image.pathname.match(/^\/[\da-f]{2}\/[\da-f]{2}\/[\da-f]{28}\/(.+)$/i)?.[1];
      const photo = type === "image/jpeg" && /^[\w.-]+\.jpe?g$/i.test(asset);
      const graphic = type === "image/png" && /^[\w.-]+\.png$/i.test(asset);
      // Politico labels its hosted Getty photos as binary. Only accept the credited asset path.
      const getty = type === "application/octet-stream" && /^https-delivery-gettyimages\.com\/downloads\/\d+$/.test(asset) &&
        /<media:credit\b[^>]*>[^<]*Getty Images[^<]*<\/media:credit>/i.test(item);
      if (!photo && !graphic && !getty) continue;
      images.set(article, images.has(article) ? "" : image.href);
      continue;
    }
    if (articlePath === fastCompanyPath) {
      const guid = item.match(/<guid\b[^>]*>([^<>]+)<\/guid>/i)?.[1]?.trim();
      const tags = item.match(/<media:content\b[^>]*>/gi);
      const enclosures = item.match(/<enclosure\b[^>]*>/gi);
      if (guid !== link || tags?.length !== 1 || enclosures?.length !== 1) continue;
      const { url, type, medium, width } = parseAttributes(tags[0]);
      const enclosure = parseAttributes(enclosures[0]);
      const image = URL.parse(url);
      if (image?.hostname !== imageHost || !isPublisherUrl(url, { httpsOnly: true }) ||
          !/^\/image\/upload\/.+\.(?:jpe?g|png)$/i.test(image.pathname) || !(Number(width) > 320) ||
          medium !== "image" || type !== (/\.png$/i.test(image.pathname) ? "image/png" : "image/jpeg") ||
          enclosure.url !== url || enclosure.type !== type) continue;
      const id = image.pathname.split("/").pop().match(/(?:^|-)(\d{8})(?:-|\.)/)?.[1];
      if (id && id !== article.split("/")[1]) continue;
      images.set(article, images.has(article) ? "" : image.href);
      continue;
    }
    if (articlePath === alNewsPath || articlePath === siLivePath) {
      const guid = item.match(/<guid\b[^>]*>([^<>]+)<\/guid>/i)?.[1]?.trim();
      const tags = item.match(/<media:content\b[^>]*>/gi);
      if (guid !== link || tags?.length !== 1) continue;
      const { url, type, width } = parseAttributes(tags[0]);
      const image = URL.parse(url);
      const extension = image?.pathname.match(/^\/resizer\/v2\/[A-Z2-7]{26}\.([A-Za-z]+)$/)?.[1].toLowerCase();
      if (!["jpg", "jpeg", "png"].includes(extension) || type !== (extension === "png" ? "image/png" : "image/jpeg") ||
          image.hostname !== imageHost || !isPublisherUrl(url, { httpsOnly: true }) || !image.searchParams.get("auth") ||
          !(Number(width) > 320) || !(Number(image.searchParams.get("height")) > 320)) continue;
      images.set(article, images.has(article) ? "" : image.href);
      continue;
    }
    if (articlePath === nbcNewYorkPath) {
      const id = item.match(/<guid\b[^>]*>\s*(\d+)\s*<\/guid>/i)?.[1];
      const tags = item.match(/<media:content\b[^>]*>/gi);
      if (!id || !article.endsWith("/" + id) || tags?.length !== 1) continue;
      const { url, medium, type } = parseAttributes(tags[0]);
      const image = nbcNewYorkPhoto(url);
      if (!image || medium !== "image" || !/^image\/(?:jpeg|png|webp)$/i.test(type)) continue;
      images.set(article, images.has(article) ? "" : image);
      continue;
    }
    if (articlePath === peopleArticlePath || articlePath === wsjPath) {
      // Both feeds list one story photo without dimensions. The scheduled width check measures it.
      const tags = item.match(/<media:content\b[^>]*>/gi);
      if (tags?.length !== 1) continue;
      const { url, medium, type } = parseAttributes(tags[0]);
      const image = URL.parse(url);
      if (medium !== "image" || type !== "image/jpeg" || image?.hostname !== imageHost ||
          !isPublisherUrl(url, { httpsOnly: true })) continue;
      const photo = articlePath === wsjPath ? /^https:\/\/images\.wsj\.net\/im-\d+$/.test(url) :
        /^\/thmb\/.+\.jpe?g$/i.test(image.pathname);
      if (photo) images.set(article, image.href);
      continue;
    }
    if (articlePath === interceptArticlePath) {
      // Only the first media tag describes the story. Later tags can be related articles.
      const tag = item.match(/<media:content\b[^>]*>/i)?.[0];
      if (!tag) continue;
      const { url, medium, width, height } = parseAttributes(tag);
      const image = URL.parse(url);
      if (image?.hostname === imageHost && /^\/wp-content\/uploads\/.+\.(?:jpe?g|png|webp)$/i.test(image.pathname) &&
          (!medium || medium === "image") && Number(width) >= 320 && Number(height) > 0 &&
          isPublisherUrl(url, { httpsOnly: true })) images.set(article, image.href);
      continue;
    }
    let selectedWidth = 0;
    for (const [tag] of item.matchAll(/<media:content\b[^>]*>/gi)) {
      const { url, medium, width } = parseAttributes(tag);
      const candidate = URL.parse(url);
      if (candidate?.hostname !== imageHost || !isPublisherUrl(url, { httpsOnly: true })) continue;
      if (atom) {
        if ((!medium || medium === "image") && /\.(?:jpe?g|png|webp)$/i.test(candidate.pathname)) {
          images.set(article, candidate.href);
          break;
        }
        continue;
      }
      if (medium !== "image" || !(Number(width) >= 320)) continue;
      if (articlePath === cnnArticlePath && isGenericCover(candidate.href)) continue;
      if (articlePath === apArticlePath && !candidate.pathname.startsWith("/apnews.com/")) continue;
      if (Number(width) <= selectedWidth) continue;
      images.set(article, candidate.href);
      selectedWidth = Number(width);
      if (articlePath === nytArticlePath) break;
    }
  }
  return images;
};

const texasTribuneImages = xml => {
  const images = new Map();
  const localDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" });
  const markup = xml.replace(/<!--[^]*?-->|<!\[CDATA\[[^]*?\]\]>/g, "");
  for (const [, item] of markup.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item\s*>/gi)) {
    // FeedPress keeps the full slug but replaces the article's local date with tracking IDs.
    const slug = item.match(/<link>\s*https:\/\/feeds\.texastribune\.org\/link\/16799\/\d+\/([a-z0-9-]+)\s*<\/link>/i)?.[1];
    const published = Date.parse(item.match(/<pubDate>([^<]+)<\/pubDate>/i)?.[1]);
    const tags = item.match(/<media:content\b[^>]*>/gi);
    if (!slug || !Number.isFinite(published) || tags?.length !== 1) continue;
    const { type, url } = parseAttributes(tags[0]);
    const image = URL.parse(url);
    if (!/^image\/(?:jpeg|png|webp)$/i.test(type) || image?.hostname !== "i0.wp.com" ||
        !/^\/www\.texastribune\.org\/wp-content\/uploads\/.+\.(?:jpe?g|png|webp)$/i.test(image.pathname) ||
        !isPublisherUrl(url, { httpsOnly: true })) continue;
    const path = "/" + localDate.format(published).replaceAll("-", "/") + "/" + slug;
    images.set(path, images.has(path) ? "" : image.href);
  }
  return images;
};

const peopleFeedPage = xml => {
  const images = publisherFeedImages(xml, { articlePath: peopleArticlePath, imageHost: "people.com" });
  const header = xml.replace(/<!--[^]*?-->|<!\[CDATA\[[^]*?\]\]>/g, "").split(/<item\b/i, 1)[0];
  const next = Array.from(header.matchAll(/<atom:link\b[^>]*>/gi), ([tag]) => parseAttributes(tag))
    .find(link => link.rel === "next");
  return { images, hasNext: images.size > 0 && next?.href === PEOPLE_FEED + "?page=2" };
};

const SBS_IMAGE = /^https:\/\/img\.sbs\.co\.kr\/newimg\/news\/\d{8}\/\d+_1280\.jpg$/;
const asiaEconomyId = url => /^https:\/\/view\.asiae\.co\.kr\/en\/article\/[A-Z]+\/(\d{19})$/.exec(url)?.[1];
const ASIA_ECONOMY_IMAGE = /^https:\/\/cphoto\.asiae\.co\.kr\/listimglink\/1\/\d{19}_\d{10}\.jpg$/;
const STRAITS_IMAGE = /^https:\/\/cassette\.sphdigital\.com\.sg\/image\/straitstimes\/[a-f0-9]{64}\?t=og$/;
const FOX_IMAGE = /^https:\/\/static\.foxnews\.com\/foxnews\.com\/content\/uploads\/\d{4}\/\d{2}\/[\w-]+\.(?:jpe?g|png|webp)$/i;
const TRUTHOUT_IMAGE = /^https:\/\/truthout\.org\/app\/uploads\/\d{4}\/\d{2}\/[\w-]+\.(?:jpe?g|png|webp)$/i;

// Cache the publisher metadata, then compare each syndicated headline separately.
const syndicatedStory = (html, url, approvedImage) => {
  const head = html.split(/<\/head\s*>/i, 1)[0].replace(/<!--[\s\S]*?(?:-->|$)|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  const canonical = [...head.matchAll(/<link\b[^>]*>/gi)].map(([tag]) => parseAttributes(tag))
    .filter(link => link.rel === "canonical");
  if (canonical.length !== 1 || canonical[0].href !== url) return null;
  const tags = [...head.matchAll(/<meta\b[^>]*>/gi)].map(([tag]) => parseAttributes(tag));
  const unique = property => {
    const matches = tags.filter(tag => tag.property === property);
    return matches.length === 1 ? matches[0].content : "";
  };
  const image = unique("og:image");
  if (unique("og:url") !== url || !approvedImage.test(image)) return null;
  return { title: unique("og:title"), image };
};

const youtubePlayerId = html => {
  const frames = typeof html === "string" && html.match(/<iframe\b[^>]*>/gi);
  if (frames?.length !== 1) return "";
  return /^(?:https:)?\/\/www\.youtube\.com\/embed\/([\w-]{11})(?:\?|$)/.exec(parseAttributes(frames[0]).src)?.[1];
};

const vanHollenVideo = (html, url) => {
  const story = syndicatedStory(html, url, /^https:\/\//);
  if (!story) return null;
  const image = extractMetaImage(html, url, { publisherOnly: true });
  if (image) return { image };
  if (!VAN_HOLLEN_LOGO.test(story.image)) return null;

  // Require the primary player and the page's share link to identify the same video.
  const clean = html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  const sections = [...clean.matchAll(/<main\b[^>]*>([\s\S]*?)<\/main\s*>/gi)];
  if (sections.length !== 1) return null;
  const main = sections[0][1];
  const shares = (main.match(/<a\b[^>]*>/gi) || []).map(parseAttributes).filter(a => a.id === "share-youtube");
  const headings = [...main.matchAll(/<h1\b[^>]*>([^<]+)<\/h1\s*>/gi)];
  if (shares.length !== 1 || headings.length !== 1) return null;
  const id = youtubePlayerId(main);
  if (!id || shares[0].href?.replace(/^http:/, "https:") !== "https://www.youtube.com/watch?v=" + id) return null;
  return { id, title: decodeHtml(headings[0][1]).trim() };
};

const vanHollenCover = async (article, load) => {
  const page = await load({ url: article, html: true, useF5Agent: true, parse: html => vanHollenVideo(html, article) });
  if (!page?.id) return page?.image || "";
  const watch = "https://www.youtube.com/watch?v=" + page.id;
  const url = "https://www.youtube.com/oembed?url=" + encodeURIComponent(watch) + "&format=json";
  const video = await load({ url, json: true, useF5Agent: true, parse: JSON.parse });
  return video?.type === "video" && video.provider_name === "YouTube" && youtubePlayerId(video.html) === page.id &&
    video.author_url === "https://www.youtube.com/@senatorvanhollen" && video.title === page.title &&
    video.thumbnail_url === "https://i.ytimg.com/vi/" + page.id + "/hqdefault.jpg" ? video.thumbnail_url : "";
};

const yesArticlePath = value => {
  const url = URL.parse(value);
  return url && ["www.yesmagazine.org", "yesmagazine.org"].includes(url.hostname) &&
    isPublisherUrl(value, { httpsOnly: true }) &&
    /^\/(?:[a-z-]+\/)?\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]+\/?$/.test(url.pathname)
    ? url.pathname.replace(/\/$/, "") : "";
};

const yesStories = xml => {
  const stories = new Map();
  for (const [, item] of xml.replace(/<!--[^]*?-->/g, "").matchAll(/<item\b[^>]*>([^]*?)<\/item\s*>/gi)) {
    const path = yesArticlePath(decodeHtml(item.match(/<link>\s*([^<]+)\s*<\/link>/i)?.[1] || ""));
    if (!path) continue;
    const title = decodeHtml((item.match(/<title>([^]*?)<\/title>/i)?.[1] || "").replace(/<!\[CDATA\[([^]*?)\]\]>/g, "$1")).trim();
    const content = item.match(/<content:encoded>\s*<!\[CDATA\[([^]*?)\]\]>\s*<\/content:encoded>/i)?.[1] || "";
    const links = [...content.matchAll(/<p\b[^>]*>\s*<em>This story was co-published with<\/em>\s*(<a\b[^>]*>Truthout<\/a>)\.\s*<\/p>/gi)]
      .map(([, tag]) => parseAttributes(tag).href);
    const url = links.length === 1 ? links[0] : "";
    const slug = path.split("/").at(-1);
    const valid = title && url === `https://truthout.org/articles/${slug}/`;
    stories.set(path, stories.has(path) ? null : { title, url: valid ? url : "" });
  }
  return stories;
};

const fetchPublisherFeed = async (feed, fetchImpl, resolveHostname, timeoutMs) => {
  const { url } = feed;
  const controller = new AbortController();
  const operation = async () => {
    if (!(await isSafeHttpUrl(url, { resolveHostname })) || controller.signal.aborted) return null;
    const response = await fetchImpl(url, {
      ...(feed.redirectOnly ? { method: "HEAD" } : {}),
      headers: feed.redirectOnly ? {} : {
        Accept: feed.json ? "application/json" : feed.html ? "text/html" :
          url === KANSAS_REFLECTOR_FEED || feed.articlePath === ohioCapitalJournalPath
            ? "text/html,application/rss+xml,application/xml" : "application/rss+xml, application/xml, text/xml",
        ...(feed.useF5Agent || feed.articlePath === whoWhatWhyPath || feed.articlePath === mississippiTodayPath || url === PBS_RSS_BASE + "world" ||
          [HILL_PARTNER_FEED, CNN_PARTNER_FEED, KANSAS_REFLECTOR_FEED, ATLANTIC_FEED].includes(url)
          ? { "User-Agent": F5_USER_AGENT } : {}),
      },
      agent: makeSafeAgent(resolveHostname), redirect: "manual", signal: controller.signal,
    });
    try {
      if (feed.redirectOnly) {
        return [301, 302, 303, 307, 308].includes(response.status) ? getHeader(response, "location") : null;
      }
      const type = getHeader(response, "content-type");
      const expected = feed.json ? /^application\/json(?:;|$)/i :
        feed.html ? /^text\/html(?:;|$)/i : /\b(?:rss\+xml|xml)\b/i;
      if (!response.ok || !expected.test(type)) return null;
      const body = await readResponseBody(response, feed.headOnly ? 16 * 1024 : PUBLISHER_FEED_MAX_BYTES, false, feed.headOnly);
      if (feed.parse) return feed.parse(body);
      const images = publisherFeedImages(body, feed);
      // A single cached Top Stories response serves AP article paths and syndicated headlines.
      return url === AP_TOP_STORIES_FEED ? apWireStories(body, images) : images;
    } finally {
      await destroyResponseBody(response);
    }
  };
  try {
    return await withTimeout(operation(), timeoutMs, () => controller.abort());
  } catch {
    return null;
  }
};

const cachedPublisherFeed = async (feed, ttlMs, options, timeoutMs) => {
  const { url } = feed;
  const fetchImpl = normalizeFetch(options.fetchImpl || fetch);
  if (typeof fetchImpl !== "function") return null;
  let cache = publisherFeedCaches.get(fetchImpl);
  if (!cache) {
    cache = new Map();
    publisherFeedCaches.set(fetchImpl, cache);
  }
  const startedAt = Date.now();
  let entry = cache.get(url);
  if (!entry || entry.expiresAt <= startedAt) {
    if (options.takePublisherRequest && !options.takePublisherRequest()) return null;
    const resolveHostname = options.resolveHostname || dns.lookup;
    entry = { expiresAt: startedAt + ttlMs, result: fetchPublisherFeed(feed, fetchImpl, resolveHostname, timeoutMs) };
    // Short links vary by story. Retire expired keys on cache misses.
    for (const [key, value] of cache) {
      if (value.expiresAt <= startedAt) cache.delete(key);
    }
    cache.set(url, entry);
  }
  return withTimeout(entry.result, timeoutMs, () => {});
};

const fetchNytRssImage = async (article, options) => {
  const section = article.split("/")[4];
  const feed = NYT_SECTION_FEEDS.get(section) || "HomePage";
  const timeoutMs = Math.min(options.timeoutMs || NYT_FALLBACK_TIMEOUT_MS, NYT_FALLBACK_TIMEOUT_MS);
  const startedAt = Date.now();
  const url = `${NYT_RSS_BASE}${feed}.xml`;
  const articlePath = feed === "Upshot" ? nytSectionArticlePath(section) : nytArticlePath;
  const ttlMs = feed === "Upshot" ? SCHEDULED_PUBLISHER_FEED_TTL_MS : NYT_FEED_TTL_MS;
  const images = await cachedPublisherFeed({ url, articlePath, imageHost: "static01.nyt.com" },
    ttlMs, options, timeoutMs);
  const image = images?.get(article);
  const remaining = timeoutMs - (Date.now() - startedAt);
  if (!image || remaining <= 0) return "";
  const width = await fetchImageWidth(image, { fetchImpl: options.fetchImpl, resolveHostname: options.resolveHostname,
    publisherOnly: true, httpsOnly: true, imageTimeoutMs: remaining });
  return width > 320 ? image : "";
};

const imageSource = async (data, options = {}) => {
  const redditImage = options.publisherOnly ? "" : redditImageSource(data);
  const fallback = options.publisherOnly ? "" : data.thumbnail || "";
  const tryPublisher = options.preferArticleImage === true && isSmallRedditThumbnail(redditImage);
  if (redditImage && !tryPublisher) {
    return redditImage;
  }

  const articleUrl = data.url_overridden_by_dest || data.url;
  if (!articleUrl || !isExternalLinkPost(data)) {
    return redditImage || fallback;
  }

  // Scheduled repairs measure image dimensions before saving the cover.
  if (options.publisherOnly && options.takePublisherRequest) {
    const load = feed => cachedPublisherFeed(feed, SCHEDULED_PUBLISHER_FEED_TTL_MS,
      options, Math.min(options.timeoutMs || NYT_FALLBACK_TIMEOUT_MS, NYT_FALLBACK_TIMEOUT_MS));
    if (VAN_HOLLEN_VIDEO.test(articleUrl)) return vanHollenCover(articleUrl, load);
    const newsdaySlug = newsdayWireSlug(articleUrl, data.thumbnail);
    if (newsdaySlug || canadianPressWorld(articleUrl)) return apWireCover(data, articleUrl, load, newsdaySlug);
    const foxUrl = whmiFoxUrl(articleUrl);
    if (foxUrl) {
      const story = await load({ url: foxUrl, html: true, parse: html => syndicatedStory(html, foxUrl, FOX_IMAGE) });
      return story?.title && story.title === data.title ? story.image : "";
    }
    const parsedArticle = URL.parse(articleUrl);
    const asiaId = asiaEconomyId(articleUrl);
    if (asiaId) {
      const canonical = "https://www.asiae.co.kr/en/article/" + asiaId;
      const story = await cachedPublisherFeed({
        url: articleUrl, html: true, useF5Agent: true, headOnly: true,
        parse: html => /<\/head\s*>/i.test(html) ? syndicatedStory(html, canonical, ASIA_ECONOMY_IMAGE) : null,
      }, SCHEDULED_PUBLISHER_FEED_TTL_MS, options, Math.min(options.timeoutMs ?? 2000, 2000));
      return story?.image || "";
    }
    if (parsedArticle?.hostname === "calmatters.org") {
      const path = calMattersPath(articleUrl);
      if (!path) return "";
      const feed = { url: "https://calmatters.org/feed/", articlePath: calMattersPath,
        imageHost: "i0.wp.com", featuredImagePath: "/calmatters.org/wp-content/uploads/" };
      const first = await load(feed);
      if (!first?.size || first.has(path)) return first?.get(path) || "";
      const second = await load({ ...feed, url: feed.url + "?paged=2" });
      return second?.get(path) || "";
    }
    if (parsedArticle?.hostname === "mnews.sbs.co.kr" && parsedArticle.pathname === "/english/article.do") {
      // The mobile redirect drops the ID. The desktop page uses news_id in both identity tags.
      const id = parsedArticle.search.match(/^\?newsId=(N\d{10})$/)?.[1];
      if (!id || !isPublisherUrl(articleUrl, { httpsOnly: true })) return "";
      const url = "https://news.sbs.co.kr/english/article.do?newsId=" + id;
      const canonical = "https://news.sbs.co.kr/english/article.do?news_id=" + id;
      const story = await load({ url, html: true, parse: html => syndicatedStory(html, canonical, SBS_IMAGE) });
      return story?.image || "";
    }
    if (parsedArticle?.origin === "https://www.straitstimes.com" && !parsedArticle.username && !parsedArticle.password &&
        /^\/(?:singapore|asia|world)\/(?:[a-z0-9-]+\/)*[a-z0-9]+(?:-[a-z0-9]+)+$/.test(parsedArticle.pathname) &&
        [...parsedArticle.searchParams.keys()].every(key => key.startsWith("utm_"))) {
      const url = parsedArticle.origin + parsedArticle.pathname;
      // Headlines can change. Both the canonical link and og:url must identify the same article.
      const story = await load({ url, html: true, useF5Agent: true, parse: html => syndicatedStory(html, url, STRAITS_IMAGE) });
      return story?.image || "";
    }
    if (!options.fetchImpl && !options.fetchArticleImageImpl && parsedArticle?.origin === "https://www.chron.com" && !parsedArticle.username && !parsedArticle.password &&
        /^\/(?:[a-z0-9-]+\/)+article\/[a-z0-9-]+-\d+\.php$/.test(parsedArticle.pathname)) {
      return chronCover(new URL(parsedArticle.pathname, parsedArticle.origin), options);
    }
    if (["www.texastribune.org", "texastribune.org"].includes(parsedArticle?.hostname)) {
      if (!isPublisherUrl(articleUrl, { httpsOnly: true }) ||
          !/^\/\d{4}\/\d{2}\/\d{2}\/[a-z0-9-]+\/?$/.test(parsedArticle.pathname)) return "";
      const images = await load({ url: "https://feeds.texastribune.org/feeds/main/", parse: texasTribuneImages });
      return images?.get(parsedArticle.pathname.replace(/\/$/, "")) || "";
    }
    if (isPeopleUrl(articleUrl)) {
      const peoplePath = peopleArticlePath(articleUrl);
      if (!peoplePath) return "";
      const first = await load({ url: PEOPLE_FEED, parse: peopleFeedPage });
      const image = first?.images.get(peoplePath);
      if (image || !first?.hasNext) return image || "";
      const second = await load({ url: PEOPLE_FEED + "?page=2", parse: peopleFeedPage });
      return second?.images.get(peoplePath) || "";
    }
    const yesPath = yesArticlePath(articleUrl);
    if (yesPath) {
      const stories = await load({ url: "https://www.yesmagazine.org/feed", parse: yesStories });
      if (!stories) return "";
      const entry = stories.get(yesPath);
      if (entry?.url) {
        const story = await load({ url: entry.url, html: true, parse: html => syndicatedStory(html, entry.url, TRUTHOUT_IMAGE) });
        return story?.title && story.title === entry.title ? story.image : "";
      }
      if (stories.has(yesPath) && !entry) return "";
    }
    // Only the bare HTTP links need the feed. Canonical HTTPS links already yield article photos.
    const independent = articleUrl.startsWith("http://") && independentPoliticsPath(articleUrl);
    if (independent) {
      const images = await load({ url: "https://www.independent.co.uk/news/world/americas/us-politics/rss",
        articlePath: independentPoliticsPath });
      return images?.get(independent) || "";
    }
    const path = sfgate.articlePath(articleUrl);
    if (path) return sfgate.findCover(path, load);
    const hasCachedFeed = url => {
      const cache = publisherFeedCaches.get(normalizeFetch(options.fetchImpl || fetch));
      return cache?.get(url)?.expiresAt > Date.now();
    };
    const canCheckRedirects = url => !options.remainingPublisherRequests ||
      options.remainingPublisherRequests() >= 2 || hasCachedFeed(url);
    const lastHour = data.thumbnailQualityCheckedAt ? new Date(data.thumbnailQualityCheckedAt).getUTCHours() : null;
    const retryMissing = lastHour !== null && lastHour % 2 === 0 && !hasUsableThumbnail(data.thumbnail);
    const card = await publisherCards.findCover(articleUrl, data.title, load, canCheckRedirects, retryMissing);
    if (card !== null) return card;
    for (const feed of SCHEDULED_PUBLISHER_FEEDS) {
      if (feed.subreddit && feed.subreddit !== data.sub) continue;
      const article = feed.articlePath(articleUrl);
      if (!article) continue;
      // Don't spend a redirect slot refreshing expired RSS for an unchecked CBC preview.
      if (data.sub === "worldnews" && cbcWorldId(articleUrl) && !data.thumbnailQualityCheckedAt &&
          imageUrlWidth(data.thumbnail) === 140 && data.thumbnailPreviewSince instanceof Date &&
          Date.now() - data.thumbnailPreviewSince.getTime() >= SCHEDULED_PUBLISHER_FEED_TTL_MS &&
          options.remainingPublisherRequests?.() >= 2 && !hasCachedFeed(feed.url)) break;
      // Switch sources on a later completed check without adding a request on a miss.
      if (feed.articlePath === bbcUkPath) {
        // An RSS miss plus a redirect can exhaust both slots without recording a check.
        // Allow an hourly retry, then reserve both slots for the article if RSS is cold.
        const since = data.thumbnailPreviewSince instanceof Date ? data.thumbnailPreviewSince.getTime() : data.created_utc * 1000;
        if (lastHour !== null || (Date.now() - since >= 90 * 60_000 && !hasCachedFeed(feed.url))) break;
      }
      if ([skyNewsPath, iltaSanomatId, scienceNewsPath].includes(feed.articlePath) &&
          lastHour !== null && lastHour % 2 === 0) break;
      if (feed.articlePath === wsjPath && article.startsWith("/finance/")) {
        const markets = await load({ ...feed, url: "https://feeds.content.dowjones.io/public/rss/RSSMarketsMain" });
        return markets?.get(article) || "";
      }
      if (feed.articlePath === politicoPath) {
        const url = "https://rss.politico.com/" + politicoSection(article, data.sub, lastHour) + ".xml";
        const section = await load({ ...feed, url });
        return section?.get(article) || "";
      }
      if (feed.url === AP_TOP_STORIES_FEED && lastHour !== null) {
        if (lastHour % 2 === 1) return publisherCards.apCover(article, data.title, load, apArticlePath);
        if (AP_SPORTS_PATH.test(article)) {
          const sports = await load({ ...feed, url: AP_SPORTS_FEED });
          return sports?.get(article) || "";
        }
      }
      const feedTimeoutMs = feed.timeoutMs || NYT_FALLBACK_TIMEOUT_MS;
      const images = await cachedPublisherFeed(feed,
        SCHEDULED_PUBLISHER_FEED_TTL_MS, options, Math.min(options.timeoutMs || feedTimeoutMs, feedTimeoutMs));
      if (feed.url === NYT_RSS_BASE + "World.xml" && images && !images.has(article)) {
        const alias = images.get("headline:" + article);
        return alias && alias.title === data.title ? images.get(alias.article) || "" : "";
      }
      const image = images?.get(article);
      if (image) {
        if (feed.imageHost === "i.cbc.ca" && CBC_FULL_IMAGE.test(image)) {
          options.onCbcImage?.(image, "cbc_rss");
        }
        return image;
      }
      if (feed.articlePath === bbcUkPath && !images) return "";
      if (feed.articlePath === nbcNewYorkPath && (!images || NBC_NY_TILE.test(data.thumbnail))) return "";
      if (feed.url === AP_US_NEWS_FEED) {
        if (!images) return "";
        // Sports gets the first fallback slot for sports stories. Later checks use the normal rotation.
        const url = lastHour === null && AP_SPORTS_PATH.test(article)
          ? AP_SPORTS_FEED : AP_NEWS_FALLBACKS[new Date().getUTCHours() % AP_NEWS_FALLBACKS.length];
        const fallback = await load({ ...feed, url });
        return fallback?.get(article) || "";
      }
      if (feed.articlePath === euromaidanPath) {
        if (!images || images.has(article) || ![...images.values()].some(Boolean)) return "";
        // Only older stories can have rolled off the first page, including earlier posts on its last day.
        const day = article.slice(0, 11);
        if ([...images.keys()].some(path => path.slice(0, 11) < day)) return "";
        const second = await load({ ...feed, url: feed.url + "?paged=2" });
        return second?.get(article) || "";
      }
      if ((feed.articlePath === wzzmArticlePath || feed.articlePath === kforLocalPath) &&
          (!images || images.has(article) || ![...images.values()].some(Boolean))) return "";
      if ([elPasoMattersPath, uPoliticsPath, kxanInvestigationsPath, moscowTimesPath, ohioCapitalJournalPath, investingStockPath].includes(feed.articlePath) &&
          (!images?.size || images.has(article))) return "";
      if (feed.feedOnly || feed.articlePath === fastCompanyPath || feed.articlePath === alNewsPath ||
          feed.url === AP_TOP_STORIES_FEED) return "";
      break;
    }
  }

  const fetchArticleImageImpl = options.fetchArticleImageImpl || fetchArticleImage;
  const nytArticle = nytArticlePath(articleUrl);
  let rateLimited = false;
  const articleOptions = nytArticle ? {
    ...options,
    onArticleImageFailure: (failure) => {
      if (failure.status === 429) rateLimited = true;
      options.onArticleImageFailure?.(failure);
    },
  } : options;
  try {
    const articleImage = await fetchArticleImageImpl(articleUrl, articleOptions);
    if (articleImage) return articleImage;
  } catch (error) {
    reportArticleImageFailure(articleOptions, { url: articleUrl, reason: "fetch_error", details: errorFields(error) });
  }
  const nytImage = nytArticle && !rateLimited && options.allowRssFallback !== false ? await fetchNytRssImage(nytArticle, options) : "";
  return nytImage || redditImage || fallback;
};

module.exports = {
  asiaEconomyId,
  extractMetaImage,
  fetchArticleImage,
  REDDIT_LINK_PLACEHOLDER,
  hasUsableThumbnail,
  imageUrlWidth,
  isSmallRedditThumbnail,
  isExternalLinkPost,
  isPublisherUrl,
  SMALL_THUMBNAIL_PATTERN,
  NBC_NY_TILE,
  GENERIC_COVERS,
  isGenericCover,
  publisherBudgetUrl,
  apArticlePath,
  politicoPath,
  politicoPhoto,
  bbcArticlePath,
  bbcPhoto,
  nbcNewYorkPath,
  nbcNewYorkPhoto,
  fetchImageWidth,
  imageWidthFromBytes,
  redditImageSource,
  imageSource,
  isSafeHttpUrl,
  mapWithConcurrency,
  makeSafeLookup,
  selectPublicAddress,
};
