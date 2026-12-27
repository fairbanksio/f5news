const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const interceptArticle = "https://theintercept.com/2026/12/15/example/";
const interceptImage = "https://theintercept.com/wp-content/uploads/2026/12/photo.jpg?fit=1600%2C800";
const nytimesUrl = "https://www.nytimes.com/2026/12/07/upshot/example.html";
const nytimesImage = "https://static01.nyt.com/images/upshot.png";
const lgbtqNationUrl = "https://www.lgbtqnation.com/2026/12/example/";
const lgbtqNationImage = "https://lgbtqnation-wp.b-cdn.net/assets/cover.jpg?width=1200&height=630";
const reflectorUrl = "https://kansasreflector.com/2026/12/11/example/";
const reflectorImage = "https://kansasreflector.com/wp-content/uploads/2026/12/cover.jpg";
const politicsOptions = {
  publisherOnly: true, allowRssFallback: false, maxTransientRetries: 0, maxRedirects: 1,
  resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
};
const response = (contentType, body) => ({
  ok: true, status: 200, headers: { get: name => name === "content-type" ? contentType : null },
  body: Readable.from([body]),
});

for (const [name, url, feed, image, imageMarkup] of [
  ["The Intercept", interceptArticle, "https://theintercept.com/feed/", interceptImage,
    `<media:content url='${interceptImage}' width='1600' height='800' />
     <media:content url="${interceptImage.replace("photo", "related")}" medium="image" width="2400" height="1200" />`],
  ["CBC World", "https://www.cbc.ca/news/world/example-9.1234567",
    "https://rss.cbc.ca/lineup/world.xml", "https://i.cbc.ca/ais/world.jpg",
    '<description><![CDATA[<img src="https://i.cbc.ca/ais/world.jpg" width="620" height="349"/>]]></description>'],
  ["CBC Investigates", "https://www.cbc.ca/news/investigates/example-9.1234567",
    "https://rss.cbc.ca/lineup/health.xml", "https://i.cbc.ca/ais/cover.jpg",
    '<description><![CDATA[<img src="https://i.cbc.ca/ais/cover.jpg" width="620" height="349"/>]]></description>'],
  ["NYT Technology", "https://www.nytimes.com/2026/12/07/technology/example.html",
    "https://rss.nytimes.com/services/xml/rss/nyt/Technology.xml", "https://static01.nyt.com/images/technology.jpg",
    '<media:content height="1800" medium="image" url="https://static01.nyt.com/images/technology.jpg" width="1800" />'],
  ["NYT Movies", "https://www.nytimes.com/2026/12/07/movies/example.html",
    "https://rss.nytimes.com/services/xml/rss/nyt/Movies.xml", "https://static01.nyt.com/images/film.jpg",
    '<media:content height="1800" medium="image" url="https://static01.nyt.com/images/film.jpg" width="1800" />'],
  ["NYT Opinion", "https://www.nytimes.com/2026/12/07/opinion/example.html",
    "https://rss.nytimes.com/services/xml/rss/nyt/Opinion.xml", "https://static01.nyt.com/images/opinion.jpg",
    '<media:content height="1652" medium="image" url="https://static01.nyt.com/images/opinion.jpg" width="1652" />'],
  ["NYT World", "https://www.nytimes.com/2026/12/07/world/europe/example.html",
    "https://rss.nytimes.com/services/xml/rss/nyt/World.xml", "https://static01.nyt.com/images/world.jpg",
    '<media:content height="1800" medium="image" url="https://static01.nyt.com/images/world.jpg" width="1800" />'],
  ["NYT Business", "https://www.nytimes.com/2026/12/07/business/energy-environment/example.html",
    "https://rss.nytimes.com/services/xml/rss/nyt/Business.xml", "https://static01.nyt.com/images/energy.jpg",
    '<media:content height="1799" medium="image" url="https://static01.nyt.com/images/energy.jpg" width="1800" />'],
  ["NYT US", "https://www.nytimes.com/2026/12/07/us/politics/example.html", "https://rss.nytimes.com/services/xml/rss/nyt/US.xml",
    "https://static01.nyt.com/images/us.jpg",
    '<media:content url="https://static01.nyt.com/images/small.jpg" medium="image" width="320" />' +
    '<media:content height="1800" medium="image" url="https://static01.nyt.com/images/us.jpg" width="1800" />'],
  ["NYT Upshot", nytimesUrl, "https://rss.nytimes.com/services/xml/rss/nyt/Upshot.xml", nytimesImage,
    `<media:content url="${nytimesImage}" medium="image" width="1000" />`],
  ["LGBTQ Nation", lgbtqNationUrl, "https://www.lgbtqnation.com/feed/", lgbtqNationImage,
    `<enclosure type="image/webp" url="https://lgbtqnation-wp.b-cdn.net/outside/cover.jpg" />
     <enclosure type="image/webp" url="${lgbtqNationImage.replace("&", "&amp;")}" />`],
  ["Kansas Reflector", reflectorUrl, "https://kansasreflector.com/feed/localFeed", reflectorImage,
    `<content:encoded><![CDATA[<figure><img width="1024" src="${reflectorImage.replace(".jpg", "-1024.jpg")}"
      srcset="${reflectorImage} 1059w, https://outside.example/cover.jpg 2000w" /></figure>
      <item><link>https://kansasreflector.com/2026/12/11/forged/</link></item>]]></content:encoded>`],
]) {
  test(`${name} supplies an exact scheduled cover within one shared publisher lookup`, async () => {
    let remaining = 1;
    const requests = [];
    const options = {
      ...politicsOptions,
      takePublisherRequest: () => remaining > 0 && Boolean(remaining--),
      fetchImpl: async (requestedUrl, request) => {
        requests.push(requestedUrl);
        assert.equal(requestedUrl, feed);
        assert.equal(request.redirect, "manual");
        if (name === "Kansas Reflector") {
          assert.equal(request.headers["User-Agent"], "F5News/1.0 (+https://f5.news)");
        }
        return response("application/rss+xml", `<rss><channel><item><link>${url}</link>${imageMarkup}</item></channel></rss>`);
      },
    };
    assert.equal(await imageSource({ sub: "politics", url: url + "?utm_source=test" }, options), image);
    assert.equal(await imageSource({ sub: "politics", url }, options), image);
    assert.equal(await imageSource({ sub: "politics", url: url.replace("example", "forged") }, options), "");
    assert.deepEqual(requests, [feed]);
    assert.equal(remaining, 0);
  });
}

for (const [section, feed] of [["business/energy-environment", "Business"], ["world/europe", "World"], ["movies", "Movies"], ["opinion", "Opinion"]]) {
  test("NYT " + feed + " skips article requests after a feed miss or restriction", async () => {
    const url = "https://www.nytimes.com/2026/12/07/" + section + "/example.html";
    for (const status of [200, 403, 429]) {
      const requests = [];
      const result = await imageSource({ sub: "worldnews", url }, {
        ...politicsOptions, takePublisherRequest: () => true,
        fetchImpl: async source => {
          requests.push(source);
          return { ...response("application/xml", "<rss><channel/></rss>"), ok: status === 200, status };
        },
        fetchArticleImageImpl: async source => { requests.push(source); return ""; },
      });
      assert.equal(result, "");
      assert.deepEqual(requests, ["https://rss.nytimes.com/services/xml/rss/nyt/" + feed + ".xml"]);
    }
  });
}

test("The Intercept never substitutes related photos for an unusable first media tag", async () => {
  for (const first of [
    'url="https://other.example/wp-content/uploads/image.jpg" width="1600" height="800"',
    `url="${interceptImage}" medium="video" width="1600" height="800"`,
    `url="${interceptImage}" medium="image"`,
    `url="${interceptImage}" width="140" height="70"`,
  ]) {
    let remaining = 1;
    const result = await imageSource({ sub: "politics", url: interceptArticle }, {
      ...politicsOptions,
      takePublisherRequest: () => remaining-- > 0,
      fetchImpl: async () => response("text/xml", `<rss><item><link>${interceptArticle}</link>
        <media:content ${first}/><media:content url="${interceptImage}" width="1200" height="800" /></item></rss>`),
    });
    assert.equal(result, "");
  }
});

test("Mississippi Free Press resolves page metadata with one F5 request", async () => {
  const url = "https://www.mississippifreepress.org/redistricting-example/";
  const image = "https://www.mississippifreepress.org/wp-content/uploads/2026/12/redistricting.jpg";
  let lookups = 0;
  assert.equal(await imageSource({ sub: "politics", url }, {
    ...politicsOptions,
    takePublisherRequest: () => ++lookups === 1,
    fetchImpl: async (requestedUrl, { headers }) => {
      assert.equal(requestedUrl, url);
      assert.deepEqual(headers, { Accept: "text/html", "User-Agent": "F5News/1.0 (+https://f5.news)" });
      return response("text/html", `<meta property="og:image" content="${image}">
        <meta property="og:image:width" content="2000">`);
    },
  }), image);
  assert.equal(lookups, 1);
});

test("CBC British Columbia uses the exact story's leading RSS description image", async () => {
  const article = "https://www.cbc.ca/news/canada/british-columbia/story-example-9.7458573";
  const image = "https://i.cbc.ca/ais/abc,123/full/max/0/default.jpg?im=Crop%3B";
  const requests = [];
  let budget = 1;
  const options = {
    ...politicsOptions,
    takePublisherRequest: () => budget > 0 && Boolean(budget--),
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(request.redirect, "manual");
      return response("application/rss+xml", '<rss><channel>' +
        '<item><link>' + article + '?cmp=rss</link><description><![CDATA[' +
        '<img src="' + image + '" width="620"/><img src="https://i.cbc.ca/ais/other.jpg" width="1400"/>' +
        ']]></description></item><item><link>' + article.replace('story-example', 'proxy-example') +
        '</link><description><![CDATA[<img src="https://i.cbc.ca.other.example/ais/other.jpg" width="900"/>]]></description></item>' +
        '</channel></rss>');
    },
  };
  assert.equal(await imageSource({ sub: "worldnews", url: article }, options), image);
  assert.equal(await imageSource({ sub: "worldnews", url: article + "?ref=share" }, options), image);
  assert.equal(await imageSource({ sub: "worldnews", url: article.replace("story-example", "proxy-example") }, options), "");
  assert.equal(await imageSource({ sub: "worldnews", url: article.replace("7458573", "7458537") }, options), "");
  assert.deepEqual(requests, ["https://www.cbc.ca/webfeed/rss/rss-canada-britishcolumbia"]);
});

test("CBC Business and British Columbia route exact articles to their own cached feeds", async () => {
  const business = "https://www.cbc.ca/news/business/cpi-inflation-november-9.7460429";
  const britishColumbia = "https://www.cbc.ca/news/canada/british-columbia/story-example-9.7458573";
  const businessFeed = "https://rss.cbc.ca/lineup/business.xml";
  const britishColumbiaFeed = "https://www.cbc.ca/webfeed/rss/rss-canada-britishcolumbia";
  const businessImage = "https://i.cbc.ca/ais/business,123/full/max/0/default.jpg?im=Crop%3B";
  const britishColumbiaImage = "https://i.cbc.ca/ais/bc,456/full/max/0/default.jpg?im=Crop%3B";
  const requests = [];
  let budget = 2;
  const item = (url, image, width = 620) => `<item><link>${url}?cmp=rss</link><description><![CDATA[
    <img src="${image}" width="${width}" />]]></description></item>`;
  const options = {
    ...politicsOptions,
    takePublisherRequest: () => budget > 0 && Boolean(budget--),
    fetchImpl: async (url, request) => {
      requests.push(url);
      assert.equal(request.redirect, "manual");
      assert.ok([businessFeed, britishColumbiaFeed].includes(url));
      return response("application/xml", '<rss><channel>' +
        item(business, url === businessFeed ? businessImage : britishColumbiaImage, 320) +
        item(britishColumbia, url === britishColumbiaFeed ? britishColumbiaImage : businessImage) +
        '</channel></rss>');
    },
  };
  assert.equal(await imageSource({ sub: "worldnews", url: business }, options), businessImage);
  assert.equal(await imageSource({ sub: "worldnews", url: britishColumbia }, options), britishColumbiaImage);
  assert.equal(await imageSource({ sub: "worldnews", url: business + "?ref=share" }, options), businessImage);
  assert.equal(await imageSource({ sub: "worldnews", url: business.replace("7460429", "7460420") }, options), "");
  assert.deepEqual(requests, [businessFeed, britishColumbiaFeed]);
  assert.equal(budget, 0);
});

test("CBC Politics reuses one feed across subreddits and matches the exact article", async () => {
  const article = "https://www.cbc.ca/news/politics/story-9.1234567";
  const other = "https://www.cbc.ca/news/politics/another-9.1234568";
  const cover = "https://i.cbc.ca/ais/photo,123/full/max/0/default.jpg?im=Crop%3B";
  const otherCover = cover.replace("photo", "other");
  const item = (url, src) => `<item><link>${url}?cmp=rss</link><description><![CDATA[
    <img src='${src}' width='620' height='349'/><p>Summary</p>]]></description></item>`;
  let budget = 1;
  const requests = [];
  const options = {
    ...politicsOptions,
    takePublisherRequest: () => budget > 0 && Boolean(budget--),
    fetchImpl: async url => {
      requests.push(url);
      return response("application/xml;charset=UTF-8", `<rss><channel>
        ${item(other, otherCover)}${item(article, cover)}</channel></rss>`);
    },
  };
  assert.equal(await imageSource({ sub: "worldnews", url: article + "?ref=share" }, options), cover);
  assert.equal(await imageSource({ sub: "politics", url: other }, options), otherCover);
  assert.equal(await imageSource({ sub: "worldnews", url: article.replace("4567", "4569") }, options), "");
  assert.deepEqual(requests, ["https://rss.cbc.ca/lineup/politics.xml"]);
  assert.equal(budget, 0);
});

test("The Atlantic matches the exact Atom article and caches its publisher image", async () => {
  const article = "https://www.theatlantic.com/ideas/2026/12/example/689767/";
  const feed = "https://www.theatlantic.com/feed/all/";
  const image = "https://cdn.theatlantic.com/thumbor/hash=/media/img/mt/2026/12/example/original.jpg";
  const requests = [];
  let budget = 1;
  const options = {
    ...politicsOptions,
    takePublisherRequest: () => budget > 0 && Boolean(budget--),
    fetchImpl: async (url, { headers }) => {
      requests.push(url);
      assert.equal(headers["User-Agent"], "F5News/1.0 (+https://f5.news)");
      return response("application/atom+xml", '<feed><entry>' +
        '<link href="' + article.replace('689767', '111111') + '" rel="self" type="text/html"/>' +
        '<link href="' + article + '?utm_source=feed" rel="alternate" type="text/html"/>' +
        '<media:content url="https://cdn.theatlantic.com.other.example/cover.jpg"/>' +
        '<media:content url="' + image + '"/></entry></feed>');
    },
  };
  assert.equal(await imageSource({ sub: "politics", url: article }, options), image);
  assert.equal(await imageSource({ sub: "politics", url: article + "?ref=share" }, options), image);
  assert.equal(await imageSource({ sub: "politics", url: article.replace("689767", "111111") }, options), "");
  assert.deepEqual(requests, [feed]);
  assert.equal(budget, 0);
});

for (const section of ["canada/british-columbia", "politics", "business", "investigates", "world"]) {
  for (const [callerTimeout, expectedTimeout] of [[undefined, 2000], [5000, 2000], [750, 750]]) {
    test(`CBC ${section} caps RSS timers at ${expectedTimeout}ms with caller timeout ${callerTimeout}`, async (t) => {
      const article = `https://www.cbc.ca/news/${section}/story-9.1234567`;
      const image = "https://i.cbc.ca/ais/cover.jpg";
      const setTimeoutImpl = global.setTimeout;
      const timers = [];
      t.mock.method(global, "setTimeout", (callback, delay, ...args) => {
        timers.push(delay);
        return setTimeoutImpl(callback, delay, ...args);
      });
      assert.equal(await imageSource({ sub: "worldnews", url: article }, {
        ...politicsOptions,
        timeoutMs: callerTimeout,
        takePublisherRequest: () => true,
        fetchImpl: async () => response("application/rss+xml", `<rss><channel><item>
          <link>${article}</link><description><![CDATA[<img src="${image}" width="620"/>]]></description>
          </item></channel></rss>`),
      }), image);
      assert.deepEqual(timers, [expectedTimeout, expectedTimeout]);
    });
  }
}

test("Other scheduled publishers keep their 1500ms RSS timeout", async (t) => {
  const setTimeoutImpl = global.setTimeout;
  const timers = [];
  t.mock.method(global, "setTimeout", (callback, delay, ...args) => {
    timers.push(delay);
    return setTimeoutImpl(callback, delay, ...args);
  });
  assert.equal(await imageSource({ sub: "politics", url: nytimesUrl }, {
    ...politicsOptions,
    timeoutMs: 5000,
    takePublisherRequest: () => true,
    fetchImpl: async () => response("application/rss+xml", `<rss><channel><item><link>${nytimesUrl}</link>
      <media:content url="${nytimesImage}" medium="image" width="1000" /></item></channel></rss>`),
  }), nytimesImage);
  assert.deepEqual(timers, [1500, 1500]);
});
