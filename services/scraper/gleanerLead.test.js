const assert = require("node:assert/strict");
const test = require("node:test");

const { extractMetaImage } = require("./imageSource");

const host = "https://jamaica-gleaner.com";
const pageUrl = host + "/article/world-news/20261217/sample-world-news-headline";
const canonical = pageUrl.replace("https:", "http:");
const asset = "2026/12/17/123456/7654321.jpg";
const imagePath = (style, file = asset, token = "Fake_123") =>
  "/sites/default/files/styles/" + style + "/public/media/article_images/" + file + "?itok=" + token;
const og = "http://jamaica-gleaner.com" + imagePath("1_1_large", asset, "Synth-12");
const hero = imagePath("hero_m_x2_scaled");
const publisherOptions = { publisherOnly: true, articleUrl: pageUrl };

const source = (size, width, height, normalWidth, candidate = imagePath("hero_" + size + "_x2_scaled")) =>
  '<source type="image/jpeg" width="' + width + '" height="' + height + '" srcset="' +
  imagePath("hero_" + size + "_scaled") + " " + normalWidth + "w, " + candidate + " " + width + 'w">';
const medium = source("m", 1656, 1103, 827);
const lead = (sources = medium) =>
  '<main><article><section class="article--main"><div class="article--featured-image">' +
  "<picture>" + sources + "</picture></div></section></article></main>";
const document = (body, canonicalUrl = canonical, ogUrl = og) =>
  '<head><link rel="canonical" href="' + canonicalUrl + '">' +
  '<meta property="og:image" content="' + ogUrl + '">' +
  '<meta property="og:image:width" content="640"></head><body>' + body + "</body>";

test("Gleaner publisher lookup picks the widest declared landscape 2x hero for the Open Graph asset", () => {
  const html = document(lead(source("l", 1297, 864, 647) + medium + source("s", 1216, 810, 608)));

  assert.equal(extractMetaImage(html, pageUrl, publisherOptions), host + hero);
  assert.equal(extractMetaImage(html, pageUrl), og);
});

test("Gleaner publisher lookup keeps the default image when the article identity differs", () => {
  const otherArticle = pageUrl.replace("sample-world-news-headline", "different-world-news-headline");

  assert.equal(extractMetaImage(document(lead(), otherArticle), pageUrl, publisherOptions), og);
  assert.equal(extractMetaImage(document(lead(), canonical.replace("jamaica-gleaner.com", "example.com")),
    pageUrl, publisherOptions), og);
  assert.equal(extractMetaImage(document(lead()), pageUrl, { ...publisherOptions, articleUrl: otherArticle }), og);
});

test("Gleaner publisher lookup requires a same-host landscape 2x hero for the exact asset", () => {
  const differentAsset = asset.replace("123456", "654321");
  const candidates = [
    source("m", 1656, 1103, 827, imagePath("hero_m_x2_scaled", differentAsset)),
    source("m", 1656, 1103, 827, "https://jamaica-gleaner.com.example.com" + hero),
    source("m", 1656, 1103, 827, imagePath("hero_m_x2_scaled", asset, "short")),
    source("m", 1656, 1700, 827),
    source("m", 1656, 1103, 827, imagePath("hero_m_scaled")),
  ];

  for (const candidate of candidates) {
    assert.equal(extractMetaImage(document(lead(candidate)), pageUrl, publisherOptions), og);
  }
});

test("Gleaner publisher lookup ignores hidden and ambiguous lead images", () => {
  for (const injected of ["<!--" + lead() + "-->", "<script type=\"text/plain\">" + lead() + "</script>",
    "<template>" + lead() + "</template>", lead() + lead()]) {
    assert.equal(extractMetaImage(document(injected), pageUrl, publisherOptions), og);
  }
});
