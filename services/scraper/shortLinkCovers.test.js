const assert = require("node:assert/strict");
const test = require("node:test");
const { imageSource } = require("./imageSource");

const title = "Example officials review funding after public council vote";
const intermediary = "https://trib.al/Example2";

for (const { name, article, handle, shortHost, did, sub } of [
  { name: "USA Today", article: "https://www.usatoday.com/story/news/politics/2026/12/21/example-officials-review-council-funding/12345678901/",
    handle: "usatoday.com", shortHost: "bit.ly", did: "did:plc:2h5oj7dfciesiknuazc3s3mo", sub: "politics" },
  { name: "Miami Herald", article: "https://www.miamiherald.com/news/nation-world/world/americas/cuba/article123456789.html",
    handle: "miamiherald.com", shortHost: "bit.ly", did: "did:plc:7blh5fitc6pgieykmlugwtxo", sub: "politics" },
  { name: "Sacramento Bee", article: "https://www.sacbee.com/news/politics-government/capitol-alert/article123456789.html",
    handle: "sacbee.com", shortHost: "bit.ly", did: "did:plc:ljuh3omrnp3oep7ibvgdrvli", sub: "politics" },
  { name: "Financial Times", article: "https://www.ft.com/content/12345678-abcd-1234-abcd-123456789abc",
    handle: "financialtimes.com", shortHost: "ft.trib.al", did: "did:plc:5u54z2qgkq43dh2nzwzdbbhb", sub: "politics" },
  { name: "Bloomberg", article: "https://www.bloomberg.com/news/articles/2026-12-22/example-officials-review-council-funding",
    handle: "bloomberg.com", shortHost: "bloom.bg", did: "did:plc:uewxgchsjy4kmtu7dcxa77us", sub: "politics" },
  { name: "Center for American Progress", article: "https://www.americanprogress.org/article/example-officials-review-1-year-of-council-funding/",
    handle: "americanprogress.bsky.social", shortHost: "ampr.gs", did: "did:plc:tmnddtemeiacznaj74xm72tq", sub: "politics" },
  { name: "Reuters", article: "https://www.reuters.com/legal/government/example-officials-review-council-funding-2026-12-18/",
    handle: "reuters.com", shortHost: "reut.rs", did: "did:plc:jbvnehrrdqoulco4rf5gxg5r", sub: "news" },
]) {
  const exactTitle = name === "Center for American Progress" || name === "Sacramento Bee";
  const testsSharedRules = name === "USA Today";
  const social = `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${handle}&limit=50&filter=posts_no_replies`;
  const short = `https://${shortHost}/Fixture1`;
  const host = new URL(article).hostname;
  const cid = "bafyfixture";
  const thumb = `https://cdn.bsky.app/img/feed_thumbnail/plain/${did}/${cid}`;
  const card = () => ({ post: {
    uri: `at://${did}/app.bsky.feed.post/fixture`,
    author: { did, handle },
    record: {
      $type: "app.bsky.feed.post", createdAt: "2026-12-17T19:00:00Z",
      text: `${title} ${short}`,
      embed: { $type: "app.bsky.embed.external", external: {
        uri: short, title, description: "Example summary.",
        thumb: { $type: "blob", ref: { $link: cid }, mimeType: "image/jpeg", size: 12345 },
      } },
    },
    embed: { $type: "app.bsky.embed.external#view", external: {
      uri: short, title, description: "Example summary.", thumb,
    } },
  } });

  const withTitle = headline => {
    const entry = card();
    entry.post.record.text = `${headline} ${short}`;
    entry.post.record.embed.external.title = headline;
    entry.post.embed.external.title = headline;
    return entry;
  };

  function setup({ feed = [card()], budget = 2, status = 302, location = article + "?tracking=fixture", finalLocation, feedStatus = 200, trackBudget = false } = {}) {
    const requests = [];
    let articles = 0;
    const options = {
      publisherOnly: true, allowRssFallback: false,
      takePublisherRequest: () => requests.length < budget,
      remainingPublisherRequests: trackBudget ? () => budget - requests.length : undefined,
      resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchImpl: async (url, request) => {
        requests.push({ url, method: request.method || "GET" });
        assert.equal(request.redirect, "manual");
        if (url === social) {
          assert.equal(request.method || "GET", "GET");
          return { ok: feedStatus === 200, status: feedStatus,
            headers: new Headers({ "content-type": "application/json" }), text: async () => JSON.stringify({ feed }) };
        }
        if (name === "Reuters" && url.startsWith("https://wzuu.com/")) {
          return { ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), text: async () => "[]" };
        }
        if (url === intermediary && finalLocation) {
          assert.equal(request.method, "HEAD");
          return { ok: false, status: 301, headers: new Headers({ location: finalLocation }) };
        }
        assert.equal(url, short);
        assert.equal(request.method, "HEAD");
        return { ok: status >= 200 && status < 300, status,
          headers: new Headers(location ? { location } : {}) };
      },
      fetchArticleImageImpl: async () => { articles += 1; return ""; },
    };
    return { requests, get articles() { return articles; },
      resolve: (url = article, headline = title, post = {}) => imageSource({ ...post, sub, url, title: headline }, options) };
  }
  const expected = [{ url: social, method: "GET" }, { url: short, method: "HEAD" }];

  if (name === "Financial Times") {
    const fiveWords = "Example councillors reconsider regional funding";

    test("Financial Times accepts a normalized five-word title only with an exact redirect", async () => {
      for (const [location, result] of [
        [article + "?tracking=fixture", thumb],
        [article + "/other", ""],
      ]) {
        const run = setup({ feed: [withTitle(fiveWords)], location });
        assert.equal(await run.resolve(article, fiveWords.toUpperCase() + "!"), result);
        assert.deepEqual(run.requests, expected);
        assert.equal(run.articles, 0);
      }
    });

    test("Financial Times rejects extended and undersized five-word candidates before checking links", async () => {
      for (const [feed, headline] of [
        [[withTitle(fiveWords)], "The " + fiveWords],
        [[withTitle("The " + fiveWords)], fiveWords],
        [[withTitle("Small teams seek new goals")], "Small teams seek new goals"],
        [[withTitle("Example councillors reconsider funding")], "Example councillors reconsider funding"],
      ]) {
        const run = setup({ feed });
        assert.equal(await run.resolve(article, headline), "");
        assert.deepEqual(run.requests, [expected[0]]);
        assert.equal(run.articles, 0);
      }
    });
  }

  if (name === "Bloomberg") {
    const headline = "Example officials review council funding after the public vote";
    const revised = "Example officials review council emergency budget after the public vote";
    const tradeTitle = "Mexico, Canada and Panama agree to reopen regional trade talks";
    const tradeStory = "https://www.bloomberg.com/news/articles/2026-12-22/mexico-canada-and-panama-agree-to-reopen-regional-trade-talks";
    const translatedTitle = "México, Canadá y Panamá acuerdan reanudar las negociaciones comerciales regionales";
    const tradeCard = () => withTitle(tradeTitle);
    const reusedTradeCard = (headline = translatedTitle, suffix = "2") => {
      const entry = withTitle(headline);
      const uri = `https://${shortHost}/Fixture${suffix}`;
      entry.post.uri = `at://${did}/app.bsky.feed.post/fixture${suffix}`;
      entry.post.record.text = `${headline} ${uri}`;
      entry.post.record.embed.external.uri = uri;
      entry.post.embed.external.uri = uri;
      return entry;
    };

    test("Bloomberg can use a translated cover only after checking the exact story redirect", async () => {
      for (const [location, budget, result] of [
        [tradeStory + "?tracking=fixture", 2, thumb],
        [tradeStory + "-other", 2, ""],
        [tradeStory, 1, ""],
      ]) {
        const run = setup({ feed: [reusedTradeCard(), tradeCard()], location, budget, trackBudget: true });
        assert.equal(await run.resolve(tradeStory, tradeTitle), result);
        assert.deepEqual(run.requests, expected.slice(0, budget));
        assert.equal(run.articles, 0);
      }
    });

    test("Bloomberg rejects ambiguous or weak translated cover matches before checking links", async () => {
      const conflictingTitle = reusedTradeCard();
      conflictingTitle.post.record.embed.external.title = "Different official title";
      const conflictingLink = reusedTradeCard();
      conflictingLink.post.record.embed.external.uri += "Other";
      const conflictingPrimary = tradeCard();
      conflictingPrimary.post.record.embed.external.title = tradeTitle + " Today";
      for (const [description, feed, url, title] of [
        ["extra reuse", [tradeCard(), reusedTradeCard(), reusedTradeCard("Another regional story", "3")]],
        ["unrelated headline", [tradeCard(), reusedTradeCard("Brasil y Chile negocian un nuevo acuerdo regional")]],
        ["only two distinct names", [tradeCard(), reusedTradeCard("México y Canadá reciben a México para negociar")]],
        ["lowercase name", [tradeCard(), reusedTradeCard(translatedTitle.replace("Panamá", "panamá"))]],
        ["all names have the same spelling", [tradeCard(), reusedTradeCard("Mexico, Canada and Panama set new border rules")]],
        ["conflicting translated title", [tradeCard(), conflictingTitle]],
        ["conflicting translated link", [tradeCard(), conflictingLink]],
        ["conflicting primary title", [conflictingPrimary, reusedTradeCard()]],
        ["different article slug", [tradeCard(), reusedTradeCard()], tradeStory + "-today"],
        ["one extra headline word", [tradeCard(), reusedTradeCard()], tradeStory, "Today " + tradeTitle],
      ]) {
        const run = setup({ feed, location: url || tradeStory });
        assert.equal(await run.resolve(url || tradeStory, title || tradeTitle), "", description);
        assert.deepEqual(run.requests, [expected[0]], description);
        assert.equal(run.articles, 0, description);
      }
    });

    test("Bloomberg requires an exact redirect even after a short headline revision", async () => {
      for (const [location, result] of [[article + "?source=fixture", thumb], [article + "-other", ""]]) {
        const run = setup({ feed: [withTitle(revised)], location });
        assert.equal(await run.resolve(article, headline), result);
        assert.deepEqual(run.requests, expected);
        assert.equal(run.articles, 0);
      }
    });

    test("Bloomberg skips ambiguous, broad and weak headline matches before checking links", async () => {
      for (const feed of [
        [withTitle(headline), withTitle(revised)],
        [withTitle(headline.replace("funding", "emergency regional spending"))],
        [withTitle(headline.replace("council funding", "regional spending"))],
        [withTitle(headline.replace("public", "closed"))],
        [withTitle(headline.replace("review", "discuss"))],
        [withTitle(headline.replace("funding", ""))],
      ]) {
        const run = setup({ feed });
        assert.equal(await run.resolve(article, headline), "");
        assert.deepEqual(run.requests, [expected[0]]);
        assert.equal(run.articles, 0);
      }
    });

    const graphics = "https://www.bloomberg.com/graphics/2026-harbor-water-pollution/";
    const graphicsTitle = "Harbor pollution affects regional shipping";
    const graphicsRevision = "Harbor council debates shipping controls";

    test("Bloomberg graphics uses the exact tracked redirect and reuses both cached responses", async () => {
      const run = setup({ feed: [withTitle(graphicsTitle)], location: graphics + "?link_source=share&utm_source=social", trackBudget: true });
      assert.equal(await run.resolve(graphics + "?taid=example&utm_medium=social", graphicsRevision), thumb);
      assert.equal(await run.resolve(graphics, graphicsTitle), thumb);
      assert.deepEqual(run.requests, expected);
      assert.equal(run.articles, 0);
    });

    test("Bloomberg graphics rejects weak, conflicting or duplicate card evidence before checking links", async () => {
      const conflicting = withTitle(graphicsTitle);
      conflicting.post.record.embed.external.title += " today";
      const duplicate = reusedTradeCard(graphicsTitle);
      duplicate.post.record.embed.external.thumb.ref.$link = "bafyduplicate";
      duplicate.post.embed.external.thumb = thumb.replace(cid, "bafyduplicate");
      for (const [feed, headline, url = graphics] of [
        [[withTitle("Harbor harbor affects regional shipping")], graphicsRevision],
        [[withTitle("Harbor port affects regional shipping")], graphicsRevision, graphics.replace("water", "port")],
        [[withTitle(graphicsTitle)], "Harbor harbor council debates fresh controls"],
        [[withTitle(graphicsTitle)], "Regional shipping council debates fresh controls"],
        [[conflicting], graphicsRevision],
        [[withTitle(graphicsTitle), duplicate], graphicsRevision],
      ]) {
        const run = setup({ feed, location: url });
        assert.equal(await run.resolve(url, headline), "");
        assert.deepEqual(run.requests, [expected[0]]);
        assert.equal(run.articles, 0);
      }
    });

    test("Bloomberg graphics rejects redirects to another path or an unsupported query and honors the budget", async () => {
      const unsupported = setup({ feed: [withTitle(graphicsTitle)], location: graphics });
      assert.equal(await unsupported.resolve(graphics + "?edition=fixture", graphicsRevision), "");
      assert.deepEqual(unsupported.requests, []);
      assert.equal(unsupported.articles, 0);

      for (const [location, budget] of [
        [graphics.replace("2026", "2025"), 2],
        [graphics.replace("pollution/", "pollution-update/"), 2],
        [graphics + "?edition=fixture", 2],
        [graphics, 1],
        [graphics, 0],
      ]) {
        const run = setup({ feed: [withTitle(graphicsTitle)], location, budget, trackBudget: true });
        assert.equal(await run.resolve(graphics, graphicsRevision), "");
        assert.deepEqual(run.requests, expected.slice(0, budget));
        assert.equal(run.articles, 0);
      }
    });

    test("Bloomberg does not follow the Reuters redirect intermediary", async () => {
      const run = setup({ budget: 3, location: intermediary, finalLocation: article });
      assert.equal(await run.resolve(), "");
      assert.deepEqual(run.requests, expected);
      assert.equal(run.articles, 0);
    });
  }

  if (name === "Reuters") {
    const original = "Officials announce emergency relief funding after coastal storms";
    const revised = "New federal aid reaches coastal counties after floods, officials say";
    const story = "https://www.reuters.com/world/americas/officials-announce-emergency-relief-funding-after-coastal-storms-2026-12-18/";
    const twoHops = [...expected, { url: intermediary, method: "HEAD" }];
    const first = () => withTitle(original);
    const second = () => {
      const entry = first();
      const alternateCid = "bafysecond";
      entry.post.uri = `at://${did}/app.bsky.feed.post/second`;
      entry.post.record.createdAt = "2026-12-17T18:00:00Z";
      entry.post.record.embed.external.uri = entry.post.embed.external.uri = "https://reut.rs/Fixture2";
      entry.post.record.embed.external.thumb.ref.$link = alternateCid;
      entry.post.embed.external.thumb = thumb.replace(cid, alternateCid);
      return entry;
    };

    test("Reuters prefers the official card on an even-hour retry of a blank cover", async () => {
      const run = setup({ feed: [first()], budget: 2, trackBudget: true, location: story });
      const cover = await run.resolve(story, original, {
        thumbnail: null, thumbnailQualityCheckedAt: new Date("2026-12-18T10:12:00-08:00"),
      });
      assert.deepEqual(run.requests, expected);
      assert.equal(cover, thumb);
      assert.equal(run.articles, 0);
    });

    test("Reuters checks the first exact original title through two cached redirects", async () => {
      const run = setup({ feed: [first(), second()], budget: 3, trackBudget: true, location: intermediary, finalLocation: story + "?source=fixture" });
      assert.equal(await run.resolve(story, revised), thumb);
      assert.equal(await run.resolve(story, revised), thumb);
      assert.deepEqual(run.requests, twoHops);
      assert.equal(run.articles, 0);
    });

    test("Reuters reserves the last lookup for the exact partner slug on a reordered headline", async () => {
      const slug = "example-says-officials-announce-emergency-relief-funding";
      const url = `https://www.reuters.com/world/example/${slug}-2026-12-18/`;
      const run = setup({ feed: [withTitle("Example says officials announce emergency relief funding")], trackBudget: true });
      await run.resolve(url, "Officials expand emergency relief funding, says Example");
      assert.deepEqual(run.requests, [expected[0], {
        url: `https://wzuu.com/wp-json/wp/v2/posts?slug=${slug}&per_page=2`, method: "GET",
      }]);
    });

    test("Reuters skips partner lookups without enough matching headline terms", async () => {
      const shortSlug = "international-officials-announce-emergency-funds";
      const url = `https://www.reuters.com/world/example/${shortSlug}-2026-12-18/`;
      for (const [articleUrl, headline] of [
        [story, "National lawmakers propose financial support for regional hospitals"],
        [url, "International officials announce emergency funds for regional hospitals"],
        [story, "Brief council vote"],
      ]) {
        const run = setup({ feed: [] });
        assert.equal(await run.resolve(articleUrl, headline), "");
        assert.deepEqual(run.requests, [expected[0]]);
        assert.equal(run.articles, 0);
      }
    });

    test("Reuters original-title matches can resolve directly or stop before a denied second hop", async () => {
      const direct = setup({ feed: [first()], location: story });
      assert.equal(await direct.resolve(story, revised), thumb);
      assert.deepEqual(direct.requests, expected);
      const denied = setup({ feed: [first()], location: intermediary, finalLocation: story });
      assert.equal(await denied.resolve(story, revised), "");
      assert.deepEqual(denied.requests, expected);
    });

    test("Reuters requires an exact original title in both card and record before checking its link", async () => {
      const conflict = first();
      conflict.post.record.embed.external.title = revised;
      for (const entry of [conflict, withTitle(original + " Today")]) {
        const run = setup({ feed: [entry], location: story });
        assert.equal(await run.resolve(story, revised), "");
        assert.deepEqual(run.requests, [expected[0]]);
      }
    });

    test("Reuters only follows a bare HTTPS intermediary and accepts the exact final story", async () => {
      for (const location of [
        "http://trib.al/Example2", "https://trib.al.example/Example2", "https://user@trib.al/Example2",
        "https://trib.al:8443/Example2", intermediary + "?unexpected=1", intermediary + "#fragment",
        "https://trib.al/nested/Example2", "https://trib.al/Example_2",
      ]) {
        const run = setup({ feed: [first()], budget: 3, location });
        assert.equal(await run.resolve(story, revised), "");
        assert.deepEqual(run.requests, expected);
      }
      for (const finalLocation of [story + "other", story + "#fragment", "https://trib.al/Third"]) {
        const run = setup({ feed: [first()], budget: 3, location: intermediary, finalLocation });
        assert.equal(await run.resolve(story, revised), "");
        assert.deepEqual(run.requests, twoHops);
        assert.equal(run.articles, 0);
      }
    });
  }

  if (exactTitle || name === "Bloomberg" || name === "Miami Herald" || name === "Reuters") {
    test(`${name} rejects a thumbnail reused for a different official story before checking links`, async () => {
      const other = withTitle("Example lawmakers approve a separate regional transport proposal");
      other.post.uri = `at://${did}/app.bsky.feed.post/other`;
      other.post.record.text = "A separate transport proposal.";
      other.post.record.embed.external.uri = `https://${shortHost}/Fixture2`;
      other.post.embed.external.uri = `https://${shortHost}/Fixture2`;
      const run = setup({ feed: [card(), other] });
      assert.equal(await run.resolve(), "");
      assert.deepEqual(run.requests, [expected[0]]);
      assert.equal(run.articles, 0);
    });
  }

  test(`${name} binds the official feed and short link to the exact destination`, async () => {
    const run = setup();
    const headline = exactTitle ? title.toUpperCase() + "!" : title;
    assert.equal(await run.resolve(article + "?source=post", headline), thumb);
    if (testsSharedRules) assert.equal(await run.resolve(), thumb);
    assert.deepEqual(run.requests, expected);
    assert.equal(run.articles, 0);
  });

  if (!testsSharedRules) {
    test(`${name} rejects missing, spoofed and mismatched redirect destinations`, async () => {
      const otherStory = article.replace(/[0-9]/, digit => digit === "9" ? "8" : "9");
      for (const options of [
        { status: 403 },
        { location: article.replace(host, host + ".example") },
        { location: otherStory },
      ]) {
        const run = setup(options);
        assert.equal(await run.resolve(), "");
        assert.deepEqual(run.requests, expected);
        assert.equal(run.articles, 0);
      }
    });
  }

  const leadingWordVariants = ["The " + title, title.split(" ").slice(1).join(" ")];

  if (exactTitle) {
    test(`${name} rejects conflicting card titles and leading-word differences before checking links`, async () => {
      const conflict = card();
      conflict.post.record.embed.external.title = title.toUpperCase();
      for (const [feed, headline] of [
        [[conflict], title],
        ...leadingWordVariants.map(variant => [[card()], variant]),
      ]) {
        const run = setup({ feed });
        assert.equal(await run.resolve(article, headline), "");
        assert.deepEqual(run.requests, [expected[0]]);
        assert.equal(run.articles, 0);
      }
    });
  }

  if (testsSharedRules) {
    test("Publisher short links normalize case and punctuation and allow one leading word", async () => {
      for (const headline of [title.toUpperCase() + "!", ...leadingWordVariants]) {
        const run = setup();
        assert.equal(await run.resolve(article, headline), thumb);
        assert.deepEqual(run.requests, expected);
        assert.equal(run.articles, 0);
      }
    });

    test("Publisher short links reject short, unrelated and ambiguous titles before checking links", async () => {
      for (const [feed, headline] of [
        [[card()], "Brief council vote"], [[card()], "A very different headline about another public funding vote"],
        [[card(), { ...card(), post: { ...card().post, uri: `at://${did}/app.bsky.feed.post/second` } }], title],
      ]) {
        const run = setup({ feed });
        assert.equal(await run.resolve(article, headline), "");
        assert.deepEqual(run.requests, [expected[0]]);
        assert.equal(run.articles, 0);
      }
    });

    test("Publisher short links reject untrusted authors, records, links and image references", async () => {
      const changes = [
        x => { x.reason = { $type: "app.bsky.feed.defs#reasonRepost" }; },
        x => { x.post.author.did = "did:plc:other"; },
        x => { x.post.author.handle = "other.example"; },
        x => { x.post.uri = `at://did:plc:other/app.bsky.feed.post/fixture`; },
        x => { x.post.uri = `at://${did}/app.bsky.feed.like/fixture`; },
        x => { x.post.uri = `at://${did}.example/app.bsky.feed.post/fixture`; },
        x => { x.post.record.reply = { parent: { uri: x.post.uri } }; },
        x => { x.post.record.$type = "app.bsky.feed.repost"; },
        x => { x.post.record.embed.$type = "app.bsky.embed.recordWithMedia"; },
        x => { x.post.embed.$type = "app.bsky.embed.images#view"; },
        x => { x.post.record.embed.external.uri = short + "Other"; },
        x => { x.post.embed.external.uri = short + "Other"; },
        x => { x.post.record.embed.external.uri = x.post.embed.external.uri = `https://${shortHost}.example/Fixture1`; },
        x => { x.post.record.embed.external.uri = x.post.embed.external.uri = `http://${shortHost}/Fixture1`; },
        x => { x.post.record.embed.external.uri = x.post.embed.external.uri = `https://user@${shortHost}/Fixture1`; },
        x => { x.post.record.embed.external.uri = x.post.embed.external.uri = short + "?unexpected=1"; },
        x => { x.post.record.embed.external.thumb.ref.$link = "bafyother"; },
        x => { delete x.post.record.embed.external.thumb; },
        x => { x.post.embed.external.thumb = thumb.replace("cdn.bsky.app", "cdn.bsky.app.example"); },
        x => { x.post.embed.external.thumb = thumb.replace(did, "did:plc:other"); },
        x => { x.post.embed.external.thumb = thumb + "?unexpected=1"; },
        x => { x.post.embed.external.thumb = thumb + "/../other"; },
      ];
      for (const change of changes) {
        const entry = card();
        change(entry);
        const run = setup({ feed: [entry] });
        assert.equal(await run.resolve(), "");
        assert.deepEqual(run.requests, [expected[0]]);
        assert.equal(run.articles, 0);
      }
    });

    test("Publisher short links require an exact HTTPS canonical redirect without following it", async () => {
      for (const location of [
        article.replace("12345678901", "92345678901"),
        article.replace(host, host + ".example"),
        article.replace(host, "user@" + host),
        article.replace(host, host + ":8443"),
        article.replace("https:", "http:"), article + "/other", article + "#fragment", short,
      ]) {
        const run = setup({ location });
        assert.equal(await run.resolve(), "");
        assert.deepEqual(run.requests, expected);
        assert.equal(run.articles, 0);
      }
      for (const status of [200, 403, 429]) {
        const run = setup({ status });
        assert.equal(await run.resolve(), "");
        assert.deepEqual(run.requests, expected);
        assert.equal(run.articles, 0);
      }
    });

    test("Publisher short-link misses and denied budgets never request article pages", async () => {
      for (const options of [{ feed: [] }, { budget: 0 }, { budget: 1 }, { feedStatus: 403 }]) {
        const run = setup(options);
        assert.equal(await run.resolve(), "");
        assert.deepEqual(run.requests, options.budget === 0 ? [] : [expected[0]]);
        assert.equal(run.articles, 0);
      }
    });
  }
}

const apDid = "did:plc:a67zdrt4nl2tv2qojpngogbq";
const apArticle = "https://apnews.com/article/council-funding-0123456789abcdef0123456789abcdef";
const apRss = "https://flipboard.com/@associatedpress/top-stories-u7govdf1z.rss";
const apSocial = "https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=apnews.com&limit=50&filter=posts_no_replies";
const short = "https://bit.ly/Example1";
const photo = "https://cdn.bsky.app/img/feed_thumbnail/plain/" + apDid + "/bafyfixture";
const apPost = { sub: "worldnews", title, url: apArticle, thumbnailQualityCheckedAt: new Date("2026-12-18T23:42:00Z") };
const apCard = (uri = short, headline = title) => ({ post: {
  uri: "at://" + apDid + "/app.bsky.feed.post/example",
  author: { did: apDid, handle: "apnews.com" },
  record: { $type: "app.bsky.feed.post", embed: { $type: "app.bsky.embed.external", external: {
    uri, title: headline, thumb: { $type: "blob", ref: { $link: "bafyfixture" } },
  } } },
  embed: { $type: "app.bsky.embed.external#view", external: { uri, title: headline, thumb: photo } },
} });

function apRun({ feed = [apCard()], budget = 2, location = apArticle + "?utm_source=bluesky", status = 301 } = {}) {
  const requests = [];
  const options = {
    publisherOnly: true, takePublisherRequest: () => budget-- > 0,
    resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchArticleImageImpl: async url => { requests.push(url); return ""; },
    fetchImpl: async (url, request) => {
      requests.push([url, request.method || "GET"]);
      assert.equal(request.redirect, "manual");
      if (url === short) return { ok: false, status, headers: new Headers({ location }) };
      return { ok: true, status: 200, headers: new Headers({ "content-type": url === apSocial ? "application/json" : "application/rss+xml" }),
        text: async () => url === apSocial ? JSON.stringify({ feed }) : "<rss/>" };
    },
  };
  return { requests, resolve: changes => imageSource({ ...apPost, ...changes }, options) };
}

test("AP World News starts with RSS and alternates sources on retries under the shared limit", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 19, 0, 42) });
  const first = apRun();
  assert.equal(await first.resolve({ thumbnailQualityCheckedAt: undefined }), "");
  assert.deepEqual(first.requests, [[apRss, "GET"]]);
  const retry = apRun();
  assert.equal(await retry.resolve({ title: "Different headline for another story on the same feed" }), "");
  assert.equal(await retry.resolve(), photo);
  assert.equal(await retry.resolve(), photo);
  assert.deepEqual(retry.requests, [[apSocial, "GET"], [short, "HEAD"]]);
  t.mock.timers.tick(3600000);
  const later = apRun();
  assert.equal(await later.resolve({ thumbnailQualityCheckedAt: new Date("2026-12-19T00:42:00Z") }), "");
  assert.deepEqual(later.requests, [[apRss, "GET"]]);
});

test("AP World News keeps a deferred redirect eligible across the next hour", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 19, 0, 42) });
  const denied = apRun({ budget: 1 });
  assert.equal(await denied.resolve(), "");
  assert.deepEqual(denied.requests, [[apSocial, "GET"]]);
  t.mock.timers.tick(3600000);
  const retry = apRun();
  assert.equal(await retry.resolve(), photo);
  assert.deepEqual(retry.requests, [[apSocial, "GET"], [short, "HEAD"]]);
});

test("AP World News requires the exact AP article and respects the initial budget", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 19, 0, 42) });
  for (const location of [apArticle.replace("0123", "9123"), apArticle.replace("apnews.com", "apnews.com.example"),
    apArticle.replace("council-", "other-")]) {
    const run = apRun({ location });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [[apSocial, "GET"], [short, "HEAD"]]);
  }
  const restricted = apRun({ status: 429 });
  assert.equal(await restricted.resolve(), "");
  assert.deepEqual(restricted.requests, [[apSocial, "GET"], [short, "HEAD"]]);
  const denied = apRun({ budget: 0 });
  assert.equal(await denied.resolve(), "");
  assert.deepEqual(denied.requests, []);
});

test("AP World News rejects conflicting card titles and reused photos", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 19, 0, 42) });
  const wrongTitle = apCard();
  wrongTitle.post.record.embed.external.title = "Different title";
  for (const feed of [[wrongTitle], [apCard(), apCard(short + "2", "Different story")]]) {
    const run = apRun({ feed });
    assert.equal(await run.resolve(), "");
    assert.deepEqual(run.requests, [[apSocial, "GET"]]);
  }
});
