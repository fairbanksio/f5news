const assert = require("node:assert/strict");
const test = require("node:test");
const { createFetchPosts, backfillMissingPostImages } = require("./index");
const { extractMetaImage, imageSource } = require("./imageSource");

const logger = { log() {}, warn() {}, error() {} };
const small = "https://external-preview.redd.it/story.jpg?width=140&s=original";
const large = "https://external-preview.redd.it/story.jpg?width=1080&s=published";
const now = new Date("2026-11-06T20:00:00Z");
const record = (overrides = {}) => ({
  _id: "fixture", title: "Story", author: "fixture", created_utc: now.getTime() / 1000 - 100,
  sub: "politics", domain: "publisher.example", url: "https://publisher.example/story", thumbnail: small,
  ...overrides,
});

const matches = (post, filter) => Object.entries(filter).every(([field, value]) => {
  if (field === "$or") return value.some((clause) => matches(post, clause));
  if (field === "$and") return value.every((clause) => matches(post, clause));
  if (value === null) return post[field] == null;
  if (typeof value !== "object") return post[field] === value;
  return Object.entries(value).every(([operator, operand]) => {
    if (operator === "$exists") return (post[field] !== undefined) === operand;
    if (operator === "$ne") return post[field] !== operand;
    if (operator === "$in") return operand.includes(post[field] ?? null);
    if (operator === "$nin") return !operand.includes(post[field]);
    if (operator === "$gt") return post[field] > operand;
    if (operator === "$lt") return post[field] != null && post[field] < operand;
    if (operator === "$regex") return new RegExp(operand, value.$options).test(post[field] || "");
    if (operator === "$options") return true;
    throw new Error(`Unsupported query operator ${operator}`);
  });
});

const model = (posts) => ({
  aggregate(pipeline) {
    const [match, fields, order, limit, unset] = pipeline;
    const cutoff = fields.$set.inFeedWindow.$and[0].$gt[1];
    const upgradePattern = fields.$set.bbcUpgrade.$regexMatch.regex;
    const upgrade = post => Number(new RegExp(upgradePattern).test(post.thumbnail || ""));
    const [idField, expiringIds] = fields.$set.expiringMissing.$in;
    assert.equal(idField, "$_id");
    assert.ok(Array.isArray(expiringIds));
    const expiring = post => Number(expiringIds.includes(post._id));
    assert.deepEqual(fields.$set, {
      bbcUpgrade: { $regexMatch: { input: { $ifNull: ["$thumbnail", ""] }, regex: upgradePattern } },
      expiringMissing: { $in: ["$_id", expiringIds] },
      inFeedWindow: { $and: [{ $gt: ["$created_utc", cutoff] }, { $gt: ["$upvoteCount", 5] }] },
      coverWaitSince: { $ifNull: ["$thumbnailQualityCheckedAt", { $toDate: { $multiply: ["$created_utc", 1000] } }] },
    });
    assert.deepEqual(order, { $sort: { bbcUpgrade: 1, expiringMissing: -1, inFeedWindow: -1, coverWaitSince: 1, created_utc: 1, _id: 1 } });
    assert.deepEqual(unset, { $unset: ["bbcUpgrade", "expiringMissing", "inFeedWindow", "coverWaitSince"] });
    const priority = post => Number(post.created_utc > cutoff && post.upvoteCount > 5);
    const waitSince = (post) => post.thumbnailQualityCheckedAt?.getTime() ?? post.created_utc * 1000;
    const selected = posts.filter((post) => matches(post, match.$match))
      .sort((a, b) => upgrade(a) - upgrade(b) || expiring(b) - expiring(a) || priority(b) - priority(a) || waitSince(a) - waitSince(b) ||
        a.created_utc - b.created_utc || String(a._id).localeCompare(String(b._id)))
      .slice(0, limit.$limit);
    return {
      option({ maxTimeMS, timeoutMS }) {
        assert.ok(maxTimeMS > 0 && maxTimeMS <= 5000);
        assert.ok(timeoutMS > 0 && timeoutMS <= 10000);
        return Promise.resolve(selected.map(post => ({ ...post })));
      },
    };
  },
  find(filter, projection, options) {
    let selected = posts.filter((post) => matches(post, filter));
    if (projection?._id === 1) {
      assert.deepEqual(projection, { _id: 1, created_utc: 1, thumbnail: 1 });
      const fallback = options.sort.created_utc === -1;
      const sort = fallback ? { created_utc: -1, upvoteCount: -1 } : { upvoteCount: -1, created_utc: 1 };
      assert.deepEqual(options, { lean: true, sort, limit: 20, maxTimeMS: 1000, timeoutMS: 1000 });
      assert.deepEqual(filter.upvoteCount, { $gt: 5 });
      const compare = fallback ? (a, b) => b.created_utc - a.created_utc || b.upvoteCount - a.upvoteCount :
        (a, b) => b.upvoteCount - a.upvoteCount || a.created_utc - b.created_utc;
      return Promise.resolve(selected.sort(compare)
        .slice(0, options.limit).map(({ _id, created_utc, thumbnail }) => ({ _id, created_utc, thumbnail })));
    }
    return {
      sort(order) {
        selected.sort((a, b) => order.created_utc * (a.created_utc - b.created_utc) ||
          (order._id ? order._id * String(a._id).localeCompare(String(b._id)) : 0));
        return this;
      },
      limit(count) { selected = selected.slice(0, count); return this; },
      then(resolve) { return Promise.resolve(selected.map((post) => ({ ...post }))).then(resolve); },
    };
  },
  async findOneAndUpdate(filter, update) {
    const post = posts.find((candidate) => matches(candidate, filter));
    if (post) Object.assign(post, update.$set);
    return post || null;
  },
});

const publisherEvent = (events, publisher, { preview, upgrades }) => {
  const snapshots = events.filter(entry => entry.Operation === "publisher");
  assert.equal(snapshots.length, 1);
  const snapshot = snapshots[0];
  assert.equal(snapshot.Service, "scraper");
  assert.equal(snapshot.Subreddit, "politics");
  assert.equal(snapshot.Publisher, publisher);
  assert.deepEqual(snapshot.PublisherPreview, preview);
  assert.deepEqual(snapshot.PublisherUpgrade, upgrades);
  const covers = events.find(entry => entry.Operation === "covers");
  assert.equal(snapshot._aws.Timestamp, covers._aws.Timestamp);
  const metric = snapshot._aws.CloudWatchMetrics[0];
  assert.equal(metric.Namespace, covers._aws.CloudWatchMetrics[0].Namespace);
  assert.deepEqual(metric.Dimensions, [["Service", "Subreddit", "Operation", "Publisher"]]);
  assert.deepEqual([...metric.Metrics].sort((a, b) => a.Name.localeCompare(b.Name)), [
    ...(preview ? [{ Name: "PublisherPreview", Unit: "Count" }] : []),
    ...(upgrades ? [{ Name: "PublisherUpgrade", Unit: "Count" }] : []),
  ]);
  assert.equal(Object.hasOwn(snapshot, "PublisherPreview"), preview !== undefined);
  assert.equal(Object.hasOwn(snapshot, "PublisherUpgrade"), upgrades !== undefined);
};

test("small scrape fallbacks never overwrite large or unknown existing images", async () => {
  for (const thumbnail of [large, "https://cdn.example/original.jpg", "https://external-preview.redd.it/original.jpg", `${small}&width=1080`]) {
    const stored = record({ thumbnail });
    const handler = createFetchPosts({
      scrapePostsImpl: async () => [{ data: record() }],
      imageSourceImpl: async () => small,
      mongooseClient: { connect: async () => {} }, newPostModel: model([stored]), logger,
      now: () => now,
    });
    await handler({ subreddit: "politics" });
    assert.equal(stored.thumbnail, thumbnail);
  }
});

test("the Reddit link icon allows an AP Politics RSS upgrade and cannot replace it later", async () => {
  const icon = "https://www.redditstatic.com/shreddit/assets/link-post-fallback.svg";
  const url = "https://apnews.com/article/example-0123456789abcdef0123456789abcdef";
  const cover = "https://ic-cdn.flipboard.com/apnews.com/photo/_xlarge.jpeg";
  const stored = record({ domain: "apnews.com", url, thumbnail: icon });
  const requests = [];
  const handler = createFetchPosts({
    scrapePostsImpl: async () => [{ data: { ...stored, thumbnail: icon } }],
    mongooseClient: { connect: async () => {} }, newPostModel: model([stored]), now: () => now, logger,
    imageSourceImpl: (post, options) => imageSource(post, {
      ...options, resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchImpl: async feed => {
        requests.push(feed);
        return { ok: true, status: 200, headers: new Headers({ "content-type": "application/rss+xml" }),
          text: async () => `<rss><item><link>${url}</link><media:content medium="image" width="1200" url="${cover}"/></item></rss>` };
      },
    }),
    fetchImageWidthImpl: async () => 1200,
  });
  await handler({ subreddit: "politics", scheduled: true });
  assert.equal(stored.thumbnail, cover);
  await handler({ subreddit: "politics", scheduled: true });
  assert.equal(stored.thumbnail, cover);
  assert.deepEqual(requests, ["https://flipboard.com/@associatedpress/politics-h8vn14lnz.rss"]);
});

test("a new post can keep its small fallback and a later source can upgrade it", async () => {
  const stored = record({ thumbnail: undefined });
  let selected = small;
  const handler = createFetchPosts({
    scrapePostsImpl: async () => [{ data: record() }], imageSourceImpl: async () => selected,
    mongooseClient: { connect: async () => {} }, newPostModel: model([stored]), logger, now: () => now,
  });
  await handler({ subreddit: "politics" });
  assert.equal(stored.thumbnail, small);
  selected = large;
  await handler({ subreddit: "politics" });
  assert.equal(stored.thumbnail, large);
});

test("a concurrent image upgrade survives a stale low-resolution scrape write", async () => {
  const stored = record();
  const handler = createFetchPosts({
    scrapePostsImpl: async () => [{ data: record() }], imageSourceImpl: async () => { stored.thumbnail = large; return small; },
    mongooseClient: { connect: async () => {} }, newPostModel: model([stored]), logger, now: () => now,
  });
  await handler({ subreddit: "politics" });
  assert.equal(stored.thumbnail, large);
});

test("recent small-image repairs verify larger bytes and respect the hourly cooldown", async () => {
  for (const width of [1080, 140, null]) {
    const stored = record();
    let attempts = 0;
    let probes = 0;
    const options = {
      newPostModel: model([stored]), logger, now: () => now,
      imageSourceImpl: async (_post, preferences) => { assert.equal(preferences.preferArticleImage, true); attempts += 1; return "https://cdn.example/original.jpg"; },
      fetchImageWidthImpl: async () => { probes += 1; return width; },
    };
    await backfillMissingPostImages("politics", options);
    assert.equal(stored.thumbnail, width === 1080 ? "https://cdn.example/original.jpg" : small);
    assert.equal(stored.thumbnailQualityCheckedAt.getTime(), now.getTime());
    await backfillMissingPostImages("politics", options);
    assert.equal(attempts, 1);
    assert.equal(probes, 1);
  }
});

test("Asia Economy shares the article and image deadline without extra checks", async t => {
  let clock = now.getTime();
  t.mock.method(Date, "now", () => clock);
  for (const [elapsed, expected] of [[100, 2000], [1700, 1800], [2000, 1500], [3500, null]]) {
    const post = record({ post_hint: "link", domain: "view.asiae.co.kr", url: "https://view.asiae.co.kr/en/article/IT/2026121701020312345" });
    const usage = { lookups: 0, imageChecks: 0 };
    const checks = [];
    await backfillMissingPostImages("politics", {
      newPostModel: model([post]), logger, now: () => now, publisherOnly: true, deadline: clock + 45000,
      publisherRequestBudget: { remaining: 1, remainingImageChecks: 1, perPublisher: 1, usageFor: () => usage },
      imageSourceImpl: async (_, options) => {
        options.takePublisherRequest();
        clock += elapsed;
        return "https://cphoto.asiae.co.kr/listimglink/1/2026121701020398765_1797460000.jpg";
      },
      fetchImageWidthImpl: async (_, options) => {
        assert.equal(options.noImageRedirects, true);
        checks.push(options.imageTimeoutMs);
        return 745;
      },
    });
    assert.deepEqual(checks, expected ? [expected] : []);
    assert.deepEqual(usage, { lookups: 1, imageChecks: checks.length });
  }
});

test("old, large, unknown-size, and native-media records are excluded from quality repair", async () => {
  const posts = [
    record({ _id: "old", created_utc: now.getTime() / 1000 - 9 * 3600 }),
    record({ _id: "large", thumbnail: large }),
    record({ _id: "unknown", thumbnail: "https://external-preview.redd.it/original.jpg" }),
    record({ _id: "image", post_hint: "image" }),
    record({ _id: "gallery", is_gallery: true }),
  ];
  await backfillMissingPostImages("politics", {
    newPostModel: model(posts), logger, now: () => now,
    imageSourceImpl: async () => { throw new Error("Unexpected image repair"); },
    fetchImageWidthImpl: async () => { throw new Error("Unexpected image probe"); },
  });
  assert.ok(posts.every((post) => post.thumbnailQualityCheckedAt === undefined));
});

test("a concurrent better image also survives the backfill repair write", async () => {
  const stored = record();
  await backfillMissingPostImages("politics", {
    newPostModel: model([stored]), logger, now: () => now,
    imageSourceImpl: async () => "https://cdn.example/replacement.jpg",
    fetchImageWidthImpl: async () => { stored.thumbnail = large; return 1200; },
  });
  assert.equal(stored.thumbnail, large);
});

test("manual publisher backfill repairs only verified external images without reading Reddit", async () => {
  const improved = "https://cdn.example/large.jpg";
  const posts = [
    record({ _id: "small", title: "Small" }),
    record({ _id: "missing", title: "Missing", thumbnail: undefined }),
    record({ _id: "unverified", title: "Unverified" }),
    record({ _id: "concurrent", title: "Concurrent", thumbnail: undefined }),
    record({ _id: "reddit", url: "https://www.reddit.com./r/politics/comments/a", thumbnail: undefined }),
    record({ _id: "gallery", is_gallery: true, thumbnail: undefined }),
    record({ _id: "otherfeed", sub: "news" }),
    record({ _id: "large", thumbnail: large }),
  ];
  const calls = [];
  const neverReadReddit = () => { throw new Error("Unexpected Reddit read"); };
  const handler = createFetchPosts({
    scrapePostsImpl: neverReadReddit, scrapeBatchImpl: neverReadReddit, inspectSessionImpl: neverReadReddit,
    newPostModel: model(posts), mongooseClient: { connect: async () => {} }, logger, now: () => now,
    imageSourceImpl: async (post, options) => {
      assert.equal(options.publisherOnly, true);
      calls.push(post._id);
      return `${improved}?id=${post._id}`;
    },
    fetchImageWidthImpl: async (url, options) => {
      assert.equal(options.publisherOnly, true);
      const id = new URL(url).searchParams.get("id");
      if (id === "concurrent") posts[3].thumbnail = large;
      return id === "unverified" ? 140 : 1200;
    },
  });
  const event = { publisherImageBackfill: true, subreddit: "politics" };
  const result = await handler(event);
  assert.deepEqual(result, { eventType: "PUBLISHER_IMAGE_BACKFILL_COMPLETED", subreddit: "politics",
    candidates: 4, attempts: 4, updated: 2, errors: 0, dependencyFailures: 0, deferred: false });
  assert.deepEqual(calls.sort(), ["concurrent", "missing", "small", "unverified"]);
  assert.equal(posts[0].thumbnail, `${improved}?id=small`);
  assert.equal(posts[1].thumbnail, `${improved}?id=missing`);
  assert.equal(posts[2].thumbnail, small);
  assert.equal(posts[3].thumbnail, large);
  assert.equal((await handler(event)).attempts, 0);
  await assert.rejects(handler({ ...event, scheduled: true }), /standalone manual/);
  await assert.rejects(handler({ ...event, subreddit: "unsupported" }), /configured subreddit/);
  await assert.rejects(handler(event, { getRemainingTimeInMillis: () => 5000 }), /Insufficient time/);
});

test("a scheduled snapshot counts a redirect toward the three publisher requests after saving the feed", async () => {
  const cover = "https://cdn.publisher.example/story.jpg";
  const posts = [
    record({ _id: "oldest", title: "Oldest story", created_utc: now.getTime() / 1000 - 600 }),
    record({ _id: "missing", title: "Missing cover", thumbnail: undefined }),
    record({ _id: "tiny", title: "Tiny cover" }),
    record({ _id: "fourth", title: "Fourth candidate", created_utc: now.getTime() / 1000 - 10 }),
    record({ _id: "large", title: "Large cover", thumbnail: large }),
    record({ _id: "cooldown", title: "Recently checked", thumbnailQualityCheckedAt: now }),
    record({ _id: "internal", title: "Internal post", url: "https://www.reddit.com/r/politics/" }),
  ];
  const requests = [];
  const events = [];
  let snapshots = 0;
  const [story] = posts;
  const handler = createFetchPosts({
    scrapePostsImpl: async ({ subreddit }) => {
      snapshots += 1;
      assert.equal(subreddit, "politics");
      return Object.assign([{ data: { ...story, permalink: "/r/politics/comments/oldest/story/" } }], { risingNavigations: 1 });
    },
    mongooseClient: { connect: async () => {} }, newPostModel: model(posts), now: () => now,
    logger: { ...logger, log: (line) => events.push(JSON.parse(line)) },
    imageSourceImpl: async (post, options) => {
      assert.ok(story.fetchedAt instanceof Date);
      assert.equal(options.publisherOnly, true);
      assert.equal(options.maxRedirects, 1);
      assert.equal(options.maxTransientRetries, 0);
      assert.equal(options.allowRssFallback, false);
      return imageSource({ ...post, url: `https://publisher.example/${post._id}` }, {
        ...options,
        resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
        fetchImpl: async (url) => {
          const path = new URL(url).pathname;
          requests.push(path);
          if (path !== "/canonical") {
            return { status: 301, headers: new Headers({ location: "/canonical" }) };
          }
          return { status: 200, ok: true, headers: new Headers({ "content-type": "text/html" }),
            text: async () => `<meta property="og:image" content="${cover}">` };
        },
      });
    },
    fetchImageWidthImpl: async () => 1920,
  });
  await handler({ subreddit: "politics", scheduled: true });
  assert.equal(snapshots, 1);
  assert.deepEqual(requests, ["/oldest", "/canonical", "/missing"]);
  assert.deepEqual(posts.map((post) => post.thumbnail), [cover, undefined, small, small, large, small, small]);
  assert.equal(posts[0].thumbnailQualityCheckedAt.getTime(), now.getTime());
  assert.equal(posts[1].thumbnailQualityCheckedAt, undefined);
  const completed = events.find((event) => event.eventType === "SCRAPER_JOB_COMPLETED");
  assert.equal(completed.risingNavigations, 1);
  assert.equal(completed.publisherLookups, 3);
  assert.equal(completed.publisherCoversUpdated, 1);
  const repair = events.find((event) => event.eventType === "PUBLISHER_IMAGE_BACKFILL_COMPLETED");
  assert.equal(repair.trigger, "schedule");
  assert.equal(repair.attempts, 4);
  assert.equal(repair.publisherLookups, 3);
  assert.equal(repair.updated, 1);
});

test("scheduled cover repair can serve a cache hit after all three lookup slots are spent", async () => {
  const cover = "https://cdn.publisher.example/cached.jpg";
  const posts = ["first", "second", "deferred", "cached"].map((_id, index) =>
    record({ _id, domain: "example.org", url: `https://www.example.org/${_id}`, ups: 100, upvoteCount: 100, created_utc: now.getTime() / 1000 - 100 + index }));
  const attempts = [];
  const events = [];
  const handler = createFetchPosts({
    scrapePostsImpl: async () => Object.assign([{ data: posts[0] }], { risingNavigations: 1 }),
    mongooseClient: { connect: async () => {} }, newPostModel: model(posts), now: () => now,
    logger: { ...logger, log: line => events.push(JSON.parse(line)) },
    imageSourceImpl: async (post, options) => {
      attempts.push(post._id);
      if (post._id === "cached") return cover;
      if (post._id === "deferred") {
        assert.equal(options.takePublisherRequest(), false);
        return "";
      }
      assert.equal(options.takePublisherRequest(), true);
      if (post._id === "first") assert.equal(options.takePublisherRequest(), true);
      return "";
    },
    fetchImageWidthImpl: async () => 1200,
  });
  await handler({ subreddit: "politics", scheduled: true });
  assert.deepEqual(attempts, ["first", "second", "deferred", "cached"]);
  assert.equal(posts[2].thumbnailQualityCheckedAt, undefined);
  assert.equal(posts[3].thumbnail, cover);
  const completed = events.find(event => event.eventType === "SCRAPER_JOB_COMPLETED");
  assert.equal(completed.publisherLookups, 3);
  assert.equal(completed.publisherCoversUpdated, 1);
  assert.equal(completed.risingNavigations, 1);
  publisherEvent(events, "example.org", { preview: [0, 0, 0], upgrades: [0, 0, 1] });
});

test("cached covers still have a three-image measurement limit per scheduled run", async () => {
  const cover = "https://cdn.publisher.example/cached.jpg";
  const posts = Array.from({ length: 4 }, (_, index) =>
    record({ _id: String(index), created_utc: now.getTime() / 1000 - 100 + index }));
  let imageChecks = 0;
  const handler = createFetchPosts({
    scrapePostsImpl: async () => Object.assign([{ data: posts[0] }], { risingNavigations: 1 }),
    mongooseClient: { connect: async () => {} }, newPostModel: model(posts), now: () => now,
    logger, imageSourceImpl: async () => cover,
    fetchImageWidthImpl: async () => { imageChecks += 1; return 1200; },
  });
  await handler({ subreddit: "politics", scheduled: true });
  assert.equal(imageChecks, 3);
  assert.deepEqual(posts.map(post => post.thumbnail), [cover, cover, cover, small]);
  assert.equal(posts[3].thumbnailQualityCheckedAt, undefined);
});

test("scheduled covers prioritize the posts API window and spend spare slots on older cards", async () => {
  for (const hour of [0, 10, 11, 23]) {
    const clock = new Date(now);
    clock.setUTCHours(hour);
    const seconds = clock.getTime() / 1000;
    const posts = [
      record({ _id: "low-score", created_utc: seconds - 2 * 3600, upvoteCount: 5 }),
      record({ _id: "older", created_utc: seconds - 6 * 3600, upvoteCount: 80 }),
      record({ _id: "boundary", created_utc: seconds - 4 * 3600, upvoteCount: 40 }),
      record({ _id: "waiting", created_utc: seconds - 3 * 3600, upvoteCount: 6 }),
      record({ _id: "recent", created_utc: seconds - 100, upvoteCount: 100 }),
    ];
    const lookups = [];
    const handler = createFetchPosts({
      scrapePostsImpl: async () => Object.assign([{ data: { ...posts[4], ups: 100 } }], { risingNavigations: 1 }),
      mongooseClient: { connect: async () => {} }, newPostModel: model(posts), now: () => clock, logger,
      imageSourceImpl: async (post, options) => {
        if (options.takePublisherRequest()) lookups.push(post._id);
        return "";
      },
    });
    await handler({ subreddit: "politics", scheduled: true });
    assert.deepEqual(lookups, hour >= 11 ? ["waiting", "recent", "older"] : ["older", "boundary", "waiting"]);
  }
});

test("scheduled Politics repairs unchecked older fallback cards within the existing budgets", async () => {
  let current = now;
  const seconds = now.getTime() / 1000;
  const story = (_id, hoursAgo, overrides = {}) => record({
    _id, created_utc: seconds - hoursAgo * 3600, upvoteCount: 40,
    url: `https://publisher.example/${_id}`, ...overrides,
  });
  const blank = story("blank", 12, { thumbnail: null, thumbnailQualityCheckedAt: null });
  const tiny = story("tiny", 11);
  const third = story("third", 10);
  const next = story("next", 9);
  const checked = story("checked", 8.5, { thumbnail: null, thumbnailQualityCheckedAt: new Date(seconds * 1000 - 7_200_000) });
  const rank21 = story("rank-21", 13, { upvoteCount: 1000 });
  const lowVotes = story("low-votes", 7, { upvoteCount: 5 });
  const covered = Array.from({ length: 15 }, (_, index) => story(`covered-${index}`, 6, { thumbnail: large, author: `reader-${index}` }));
  const attempts = [];
  const probes = [];
  const events = [];
  const handler = createFetchPosts({
    scrapePostsImpl: async () => [{ data: { ...covered[0], ups: 40 } }],
    mongooseClient: { connect: async () => {} }, newPostModel: model([blank, tiny, third, next, checked, rank21, lowVotes, ...covered]),
    now: () => current, logger: { ...logger, log: line => events.push(JSON.parse(line)) },
    imageSourceImpl: async (post, { takePublisherRequest }) => {
      if (!takePublisherRequest()) return "";
      attempts.push(post._id);
      return `https://publisher.example/${post._id}.jpg`;
    },
    fetchImageWidthImpl: async image => {
      probes.push(image);
      return image.endsWith("tiny.jpg") ? null : 1200;
    },
  });
  const event = { subreddit: "politics", scheduled: true };
  await handler(event);
  assert.deepEqual(attempts, ["blank", "tiny", "third"]);
  assert.equal(blank.thumbnailMeasuredWidth, 1200);
  assert.equal(tiny.thumbnail, small);
  assert.equal(tiny.thumbnailQualityCheckedAt.getTime(), now.getTime());
  assert.equal(next.thumbnailQualityCheckedAt, undefined);
  const job = events.find(entry => entry.eventType === "SCRAPER_JOB_COMPLETED");
  assert.equal(job.publisherLookups, 3);
  assert.equal(job.publisherImageChecks, 3);
  assert.equal(probes.length, 3);

  current = new Date(now.getTime() + 2 * 3600_000);
  await handler(event);
  assert.deepEqual(attempts, ["blank", "tiny", "third", "next"]);
  assert.equal(next.thumbnailMeasuredWidth, 1200);
  assert.equal(tiny.thumbnailQualityCheckedAt.getTime(), now.getTime());
  assert.equal(rank21.thumbnailQualityCheckedAt, undefined);
  assert.equal(lowVotes.thumbnailQualityCheckedAt, undefined);
});

test("scheduled World News leaves older fallback covers alone while the normal feed has a card", async () => {
  const sub = "worldnews";
  const visible = record({ sub, upvoteCount: 40, thumbnail: large });
  const old = record({ _id: "old", sub, created_utc: now.getTime() / 1000 - 10 * 3600, upvoteCount: 20, thumbnail: null });
  const attempts = [];
  const handler = createFetchPosts({
    scrapePostsImpl: async () => [{ data: { ...visible, ups: 40 } }],
    mongooseClient: { connect: async () => {} }, newPostModel: model([visible, old]), now: () => now, logger,
    imageSourceImpl: async post => { attempts.push(post._id); return ""; },
  });
  await handler({ subreddit: sub, scheduled: true });
  assert.deepEqual(attempts, []);
  assert.equal(old.thumbnailQualityCheckedAt, undefined);
});

for (const subreddit of ["politics", "worldnews"]) {
  test(`scheduled ${subreddit} covers reach older eligible posts before newer arrivals`, async () => {
    const cover = "https://cdn.publisher.example/older.jpg";
    const seconds = now.getTime() / 1000;
    const oldest = record({
      _id: "older", sub: subreddit, created_utc: seconds - 6 * 3600,
      thumbnailQualityCheckedAt: new Date(now.getTime() - 2 * 3600 * 1000),
    });
    const posts = [
      ...Array.from({ length: 12 }, (_, index) => record({
        _id: `new-${index}`, sub: subreddit, created_utc: seconds - 100 + index, url: `https://publisher-${index}.example/story`,
      })),
      oldest,
      record({ _id: "expired", sub: subreddit, created_utc: seconds - 9 * 3600 }),
      record({ _id: "cooling", sub: subreddit, created_utc: seconds - 7 * 3600, thumbnailQualityCheckedAt: now }),
    ];
    const lookups = [];
    let snapshots = 0;
    const handler = createFetchPosts({
      scrapePostsImpl: async () => {
        snapshots += 1;
        return Object.assign([{ data: posts[0] }], { risingNavigations: 1 });
      },
      mongooseClient: { connect: async () => {} }, newPostModel: model(posts), now: () => now,
      logger,
      imageSourceImpl: async (post, options) => {
        if (!options.takePublisherRequest()) return "";
        lookups.push(post._id);
        return post._id === oldest._id ? cover : "";
      },
      fetchImageWidthImpl: async () => 1400,
    });
    await handler({ subreddit, scheduled: true });
    assert.equal(snapshots, 1);
    const expected = subreddit === "worldnews" ? ["older", "new-0", "new-1", "new-2", "new-3"] : ["older", "new-0", "new-1"];
    assert.deepEqual(lookups, expected);
    assert.equal(oldest.thumbnail, cover);
    assert.equal(posts[expected.length - 1].thumbnailQualityCheckedAt, undefined);
  });
}

for (const sub of ["news", "worldnews", "politics"]) {
  test(`scheduled ${sub} respects the cover cooldown across hourly boundaries`, async () => {
    let current = now;
    const posts = ["19:00:50.000", "19:01:00.000", "19:59:59.999"].map((time, index) => record({
      sub, _id: String(index), url: `https://publisher.example/${index}`,
      created_utc: now.getTime() / 1000 - 7200, thumbnailQualityCheckedAt: new Date(`2026-11-06T${time}Z`),
    }));
    const attempts = [];
    const handler = createFetchPosts({
      scrapePostsImpl: async () => Object.assign([{ data: posts[0] }], { risingNavigations: 1 }),
      mongooseClient: { connect: async () => {} }, newPostModel: model(posts), now: () => current, logger,
      imageSourceImpl: async (post, { takePublisherRequest }) => {
        if (takePublisherRequest()) attempts.push(post._id);
        return "";
      },
    });
    await handler({ subreddit: sub, scheduled: true });
    assert.deepEqual(attempts, []);
    current = new Date(now.getTime() + 47_000);
    await handler({ subreddit: sub, scheduled: true });
    await handler({ subreddit: sub, scheduled: true });
    assert.deepEqual(attempts, ["0"]);
    assert.equal(posts[0].thumbnailQualityCheckedAt.getTime(), current.getTime());
  });
}

test("scheduled Politics retries a nearly due cover once before it leaves the eight-hour window", async () => {
  const started = new Date("2026-11-06T08:00:00.000Z");
  let current = started;
  const created = started.getTime() / 1000 - (7 * 3600 + 44 * 60 + 55);
  const posts = [
    record({ _id: "nearly-due", created_utc: created, upvoteCount: 10,
      thumbnailQualityCheckedAt: new Date(started.getTime() - 3_600_000 + 839) }),
    record({ _id: "too-early", created_utc: created + 1, upvoteCount: 10,
      thumbnailQualityCheckedAt: new Date(started.getTime() - 3_600_000 + 5000) }),
  ];
  const attempts = [];
  const handler = createFetchPosts({
    scrapePostsImpl: async () => Object.assign([{ data: posts[0] }], { risingNavigations: 1 }),
    mongooseClient: { connect: async () => {} }, newPostModel: model(posts), now: () => current, logger,
    imageSourceImpl: async (post, { takePublisherRequest }) => {
      if (!takePublisherRequest || takePublisherRequest()) attempts.push(post._id);
      return "";
    },
  });

  const manual = await handler({ subreddit: "politics", publisherImageBackfill: true });
  assert.equal(manual.candidates, 0);
  assert.deepEqual(attempts, []);

  const event = { subreddit: "politics", scheduled: true };
  await handler(event);
  await handler(event);
  assert.deepEqual(attempts, ["nearly-due"]);
  assert.equal(posts[0].thumbnailQualityCheckedAt.getTime(), started.getTime());
  assert.equal(posts[0].thumbnail, small);

  current = new Date(started.getTime() + 15 * 60 * 1000);
  await handler(event);
  assert.deepEqual(attempts, ["nearly-due", "too-early"]);
  assert.equal(posts[0].thumbnailQualityCheckedAt.getTime(), started.getTime());
});

test("scheduled Politics prioritizes expiring visible blanks and retries only after the minimum wait", async () => {
  let current = now;
  const seconds = now.getTime() / 1000;
  const priorCheck = new Date(now.getTime() - 30 * 60_000 + 59_999);
  const expiring = overrides => record({ thumbnail: null, created_utc: seconds - 215 * 60,
    upvoteCount: 30, thumbnailQualityCheckedAt: priorCheck, ...overrides });
  const blank = expiring({ _id: "blank" });
  const normal = record({ _id: "normal", created_utc: seconds - 60 * 60, upvoteCount: 90 });
  const posts = [blank, normal,
    expiring({ _id: "too-recent", thumbnailQualityCheckedAt: new Date(priorCheck.getTime() + 1) }),
    expiring({ _id: "rank-21", upvoteCount: 6 }),
    expiring({ _id: "low-votes", upvoteCount: 5 }),
    expiring({ _id: "not-expiring", created_utc: seconds - 180 * 60 }),
    expiring({ _id: "out-of-window", created_utc: seconds - 241 * 60 }),
    expiring({ _id: "small", thumbnail: small }),
    expiring({ _id: "generic", url: "https://www.cnn.com/example",
      thumbnail: "https://media.cnn.com/api/v1/images/stellar/prod/150325082132-social-gfx-breaking-news.jpg?c=original" }),
    ...Array.from({ length: 14 }, (_, index) => record({ _id: `covered-${index}`, thumbnail: large, upvoteCount: 80 })),
  ];
  const attempts = [];
  const handler = createFetchPosts({
    scrapePostsImpl: async () => Object.assign([{ data: { ...normal, ups: 90 } }], { risingNavigations: 1 }),
    mongooseClient: { connect: async () => {} }, newPostModel: model(posts), now: () => current, logger,
    imageSourceImpl: async (post, { takePublisherRequest }) => {
      assert.equal(takePublisherRequest(), true);
      attempts.push(post._id);
      return "";
    },
  });
  const event = { subreddit: "politics", scheduled: true };
  await handler(event);
  assert.deepEqual(attempts, ["blank", "normal"]);
  assert.equal(blank.thumbnailQualityCheckedAt.getTime(), now.getTime());
  current = new Date(now.getTime() + 15 * 60_000);
  await handler(event);
  assert.deepEqual(attempts, ["blank", "normal", "too-recent"]);
  current = new Date(now.getTime() + 30 * 60_000);
  await handler(event);
  assert.equal(attempts.filter(id => id === "blank").length, 1);
});

test("scheduled Politics prioritizes a placeholder before the eight-hour window shrinks", async () => {
  const beforeShrink = new Date("2026-11-06T10:45:00.000Z");
  const fresh = record({ _id: "fresh", created_utc: beforeShrink.getTime() / 1000 - 30 * 60, thumbnail: undefined, upvoteCount: 40 });
  const expiring = record({ _id: "expiring", created_utc: beforeShrink.getTime() / 1000 - 5 * 3600,
    thumbnail: "default", upvoteCount: 30, thumbnailQualityCheckedAt: new Date(beforeShrink.getTime() - 31 * 60_000) });
  const attempts = [];
  const handler = createFetchPosts({
    scrapePostsImpl: async () => Object.assign([{ data: { ...fresh, ups: 40 } }], { risingNavigations: 1 }),
    mongooseClient: { connect: async () => {} }, newPostModel: model([fresh, expiring]), now: () => beforeShrink, logger,
    imageSourceImpl: async (post, { takePublisherRequest }) => {
      assert.equal(takePublisherRequest(), true);
      attempts.push(post._id);
      return "";
    },
  });
  await handler({ subreddit: "politics", scheduled: true });
  assert.deepEqual(attempts, ["expiring", "fresh"]);
});

test("a deferred expiring cover keeps its retry for the next Politics run", async () => {
  let current = now;
  const lastCheck = new Date(now.getTime() - 35 * 60_000);
  const posts = Array.from({ length: 4 }, (_, index) => record({
    _id: String(index), url: `https://publisher.example/${index}`, upvoteCount: 30, thumbnail: undefined,
    created_utc: now.getTime() / 1000 - 215 * 60 + index, thumbnailQualityCheckedAt: lastCheck,
  }));
  const attempts = [];
  const handler = createFetchPosts({
    scrapePostsImpl: async () => Object.assign([{ data: { ...posts[0], ups: 30 } }], { risingNavigations: 1 }),
    mongooseClient: { connect: async () => {} }, newPostModel: model(posts), now: () => current, logger,
    imageSourceImpl: async (post, { takePublisherRequest }) => {
      if (takePublisherRequest()) attempts.push(post._id);
      return "";
    },
  });
  const event = { subreddit: "politics", scheduled: true };
  await handler(event);
  assert.deepEqual(attempts, ["0", "1", "2"]);
  assert.equal(posts[3].thumbnailQualityCheckedAt, lastCheck);
  current = new Date(now.getTime() + 15 * 60_000);
  await handler(event);
  assert.deepEqual(attempts, ["0", "1", "2", "3"]);
});

test("scheduled retries yield to ABC stories that have waited longer without a check", async () => {
  const sub = "news";
  const seconds = now.getTime() / 1000;
  const cover = "https://i.abcnewsfe.com/a/fixture/photo.jpg?w=1600";
  const abc = record({ _id: "abc", sub, domain: "abcnews.com", url: "https://abcnews.com/story", created_utc: seconds - 4 * 3600 });
  const posts = [
    ...Array.from({ length: 3 }, (_, index) => record({
      _id: `retry-${index}`, sub, created_utc: seconds - 6 * 3600 + index,
      thumbnailQualityCheckedAt: new Date(now.getTime() - (65 + index) * 60 * 1000),
    })),
    abc,
    record({ _id: "new", sub, url: "https://new.example/story", created_utc: seconds - 20 }),
  ];
  const lookups = [];
  const handler = createFetchPosts({
    scrapePostsImpl: async () => Object.assign([{ data: abc }], { risingNavigations: 1 }),
    mongooseClient: { connect: async () => {} }, newPostModel: model(posts), now: () => now,
    logger,
    imageSourceImpl: async (post, options) => {
      if (!options.takePublisherRequest()) return "";
      lookups.push(post._id);
      return post._id === "abc" ? cover : "";
    },
    fetchImageWidthImpl: async () => 1600,
  });
  await handler({ subreddit: sub, scheduled: true });
  assert.deepEqual(lookups, ["abc", "retry-2", "retry-1", "new"]);
  assert.equal(abc.thumbnail, cover);
  assert.equal(posts[0].thumbnailQualityCheckedAt.getTime(), now.getTime() - 65 * 60 * 1000);
});

for (const sub of ["news", "worldnews"]) {
  test(`scheduled ${sub} shares five checks across publishers and groups subdomains`, async () => {
    for (const cached of [false, true]) {
      const hosts = ["www.paper.co.uk", "mobile.paper.co.uk", "paper.co.uk", "wire.co.uk", "one.example", "two.example", "three.example"];
      const posts = hosts.map((host, index) => record({
        sub, _id: String(index), title: "Story " + index, url: `https://${host}/${index}`,
        created_utc: now.getTime() / 1000 - 200 + index,
      }));
      const events = [];
      const measured = [];
      const handler = createFetchPosts({
        scrapePostsImpl: async () => Object.assign([{ data: posts[0] }], { risingNavigations: 1 }),
        mongooseClient: { connect: async () => {} }, newPostModel: model(posts), now: () => now,
        logger: { ...logger, log: line => events.push(JSON.parse(line)) },
        imageSourceImpl: async (post, { takePublisherRequest }) =>
          cached || takePublisherRequest() ? "https://cdn.example/" + post._id : "",
        fetchImageWidthImpl: async url => { measured.push(new URL(url).pathname); return 1200; },
      });
      await handler({ subreddit: sub, scheduled: true });
      assert.deepEqual(measured, ["/0", "/1", "/3", "/4", "/5"]);
      assert.equal(posts[2].thumbnailQualityCheckedAt, undefined);
      assert.equal(posts[6].thumbnailQualityCheckedAt, undefined);
      const completed = events.find(event => event.eventType === "SCRAPER_JOB_COMPLETED");
      assert.equal(completed.publisherLookups, cached ? 0 : 5);
      assert.equal(completed.peakPublisherLookups, cached ? 0 : 2);
      assert.equal(completed.peakPublisherImageChecks, 2);
      assert.equal(completed.publisherImageChecks, 5);
      assert.equal(completed.publisherCoversUpdated, 5);
      assert.equal(completed.risingNavigations, 1);
    }
  });
}

test("a redirect uses the second publisher lookup and leaves the next article eligible", async () => {
  const sub = "news";
  const posts = ["www.example.org", "example.org", "other.example"].map((host, index) => record({
    sub, _id: String(index), title: "Story " + index, url: `https://${host}/${index}`,
    created_utc: now.getTime() / 1000 - 100 + index,
  }));
  const requests = [];
  const handler = createFetchPosts({
    scrapePostsImpl: async () => Object.assign([{ data: posts[0] }], { risingNavigations: 1 }),
    mongooseClient: { connect: async () => {} }, newPostModel: model(posts), now: () => now, logger,
    imageSourceImpl: (post, options) => imageSource(post, {
      ...options, resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchImpl: async url => {
        requests.push(url);
        return url === posts[0].url ? { status: 301, headers: new Headers({ location: "/canonical" }) }
          : { status: 404, ok: false, headers: new Headers() };
      },
    }),
  });
  await handler({ subreddit: sub, scheduled: true });
  assert.deepEqual(requests, [posts[0].url, "https://www.example.org/canonical", posts[2].url]);
  assert.equal(posts[1].thumbnailQualityCheckedAt, undefined);
  assert.equal(posts[2].thumbnailQualityCheckedAt.getTime(), now.getTime());
});

test("scheduled cover repairs compare measured width with the current preview", async () => {
  const cover = "https://publisher.example/cover.jpg?width=320";
  for (const [width, upgraded, reason, failure] of [
    [320, true, undefined],
    [140, false, "image_not_larger"],
    [null, false, "image_width_unavailable"],
    [null, false, "http_status", { reason: "http_status", status: 403 }],
  ]) {
    const stored = record({ ups: 100, domain: "example.org", url: "https://www.example.org/story" });
    const events = [];
    let snapshots = 0;
    let checks = 0;
    const handler = createFetchPosts({
      scrapePostsImpl: async () => {
        snapshots += 1;
        return Object.assign([{ data: stored }], { risingNavigations: 1 });
      },
      mongooseClient: { connect: async () => {} }, newPostModel: model([stored]), now: () => now,
      logger: { ...logger, log: line => events.push(JSON.parse(line)) },
      imageSourceImpl: async (_post, { takePublisherRequest }) => takePublisherRequest() ? cover : "",
      fetchImageWidthImpl: async (_url, options) => {
        checks += 1;
        if (failure) options.onImageFailure({ ...failure, details: "discard" });
        return width;
      },
    });
    await handler({ subreddit: "politics", scheduled: true });
    assert.equal(stored.thumbnail, upgraded ? cover : small);
    assert.equal(snapshots, 1);
    assert.equal(checks, 1);
    const snapshot = events.find(entry => entry.Operation === "covers");
    assert.equal(snapshot.Subreddit, "politics");
    assert.equal(snapshot.CoverCards, 1);
    assert.equal(snapshot.CoverTiny, upgraded ? 0 : 1);
    assert.equal(snapshot.CoverRepairs, Number(upgraded));
    assert.equal(snapshot.CoverUpgrades, Number(upgraded));
    assert.equal(snapshot.CoverSnapshot, now.getTime() / 1000);
    publisherEvent(events, "example.org", { preview: upgraded ? undefined : [0], upgrades: [Number(upgraded)] });
    assert.deepEqual(snapshot._aws.CloudWatchMetrics[0].Dimensions, [["Service", "Subreddit", "Operation"]]);
    assert.equal(JSON.stringify(snapshot).includes(stored.url), false);
    const rejected = events.find(({ eventType }) => eventType === "POST_IMAGE_BACKFILL_CANDIDATE_REJECTED");
    assert.equal(rejected?.reason, reason);
    if (rejected) {
      assert.equal(rejected.priorWidth, 140);
      assert.equal(rejected.imageWidth, width);
      assert.deepEqual(rejected.imageResolutionFailures, failure ? [failure] : undefined);
    }
    const completed = events.find(({ eventType }) => eventType === "SCRAPER_JOB_COMPLETED");
    assert.equal(completed.publisherLookups, 1);
  }
});

test("scheduled CBC checks keep the preview until the exact feed image can be measured", async () => {
  const url = "https://www.cbc.ca/news/world/story-9.1234567";
  const cover = "https://i.cbc.ca/ais/12345678-abcd-1234-abcd-123456789abc,12345/full/max/0/default.jpg?im=Crop%2Crect%3D%280%2C0%2C1280%2C720%29%3B";
  const xml = `<rss><channel><item><link>${url}?cmp=rss</link><description><![CDATA[
    <img src='${cover}' width='620' height='349'/>]]></description></item></channel></rss>`;
  const transportError = { reason: "fetch_error", noResponse: true };
  for (const [failure, width, eligible, otherStory] of [
    [transportError, null, true],
    [{ reason: "request_timeout", noResponse: true }, null, true],
    [{ reason: "http_status", status: 403 }, null, false],
    [{ reason: "fetch_error" }, null, false],
    [null, 1280, false],
    [null, 140, false],
    [transportError, null, false, true],
  ]) {
    const stored = record({ domain: "cbc.ca", sub: "worldnews", url, thumbnailCandidate: "stale" });
    const events = [];
    let checks = 0;
    const handler = createFetchPosts({
      scrapePostsImpl: async () => Object.assign([{ data: stored }], { risingNavigations: 1 }),
      mongooseClient: { connect: async () => {} }, newPostModel: model([stored]), now: () => now,
      logger: { ...logger, log: line => events.push(JSON.parse(line)) },
      imageSourceImpl: (post, options) => imageSource(post, {
        ...options, resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
        fetchImpl: async () => ({ ok: true, status: 200, headers: new Headers({ "content-type": "application/xml" }),
          text: async () => otherStory ? xml.replace("1234567?", "1234568?") : xml }),
        fetchArticleImageImpl: async () => cover,
      }),
      fetchImageWidthImpl: async (image, options) => {
        assert.equal(image, cover);
        checks += 1;
        if (failure) options.onImageFailure(failure);
        return width;
      },
    });
    await handler({ subreddit: "worldnews", scheduled: true });
    assert.equal(checks, 1);
    assert.equal(stored.thumbnailCandidate, eligible ? cover : null);
    assert.equal(stored.thumbnail, width === 1280 ? cover : small);
    assert.equal(stored.thumbnailMeasuredWidth, width === 1280 ? 1280 : null);
    const job = events.find(event => event.eventType === "SCRAPER_JOB_COMPLETED");
    assert.equal(job.publisherLookups, 1);
    assert.equal(job.publisherImageChecks, 1);
    assert.equal(job.publisherCoversUpdated, width === 1280 ? 1 : 0);
  }
});

test("scheduled CBC article matches preserve the preview when the width connection fails", async () => {
  const url = "https://www.cbc.ca/news/world/story-9.1234567";
  const cover = "https://i.cbc.ca/ais/12345678-abcd-1234-abcd-123456789abc,12345/full/max/0/default.jpg?im=Crop%2Crect%3D%280%2C0%2C1280%2C720%29%3B";
  const article = `<link rel="canonical" href="${url}"><meta property="og:image" content="${cover}Resize%3D620">
    <img data-cy="leadmedia-story-img" src="${cover}">`;
  const disconnected = { reason: "fetch_error", widthOutcome: "connect", noResponse: true };
  for (const [html, failure, source, candidate] of [
    [article, disconnected, "cbc_article", cover],
    [article.replaceAll("12345678-abcd-1234-abcd-123456789abc", "1.1234567"), disconnected,
      "cbc_article", cover.replace("12345678-abcd-1234-abcd-123456789abc", "1.1234567")],
    [article, { reason: "http_status", status: 403 }, "cbc_article", undefined],
    [article, { reason: "fetch_error", widthOutcome: "certificate" }, "cbc_article", undefined],
    [article, { reason: "fetch_error", widthOutcome: "response" }, "cbc_article", undefined],
    [article.replace("story-9", "other-9"), disconnected, "unverified", undefined],
    [article.replace("12345678", "11111111"), disconnected, "unverified", undefined],
    [article.replace("leadmedia-story-img", "related"), disconnected, "unverified", undefined],
    [article.replaceAll("i.cbc.ca", "i.cbc.ca.example.org"), disconnected, "unverified", undefined],
    [article + `<img data-cy="leadmedia-story-img" src="${cover}">`, disconnected, "unverified", undefined],
  ]) {
    const stored = record({ domain: "cbc.ca", sub: "worldnews", url });
    const requests = [];
    const events = [];
    const handler = createFetchPosts({
      scrapePostsImpl: async () => Object.assign([{ data: stored }], { risingNavigations: 1 }),
      mongooseClient: { connect: async () => {} }, newPostModel: model([stored]), now: () => now,
      logger: { ...logger, log: line => events.push(JSON.parse(line)) },
      imageSourceImpl: (post, options) => imageSource(post, {
        ...options, resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
        fetchImpl: async link => {
          requests.push(link);
          return { ok: true, status: 200, headers: new Headers({ "content-type": link === url ? "text/html" : "application/xml" }),
            text: async () => link === url ? html : "<rss><channel/></rss>" };
        },
      }),
      fetchImageWidthImpl: async (image, options) => {
        if (candidate) assert.equal(image, candidate);
        options.onImageFailure(failure);
        return null;
      },
    });
    await handler({ subreddit: "worldnews", scheduled: true });
    assert.deepEqual(requests, ["https://rss.cbc.ca/lineup/world.xml", url]);
    assert.equal(stored.thumbnail, small);
    assert.equal(stored.thumbnailCandidate, candidate);
    assert.equal(stored.thumbnailMeasuredWidth, null);
    const eventType = candidate ? "POST_IMAGE_BACKFILL_BROWSER_CHECK" : "POST_IMAGE_BACKFILL_CANDIDATE_REJECTED";
    const diagnostic = events.find(event => event.eventType === eventType);
    assert.equal(diagnostic.imageSource, source);
    assert.equal(diagnostic.noResponse, Boolean(failure.noResponse));
    assert.equal(diagnostic.widthOutcome, failure.widthOutcome || "response");
    const job = events.find(event => event.eventType === "SCRAPER_JOB_COMPLETED");
    assert.equal(job.publisherLookups, 2);
    assert.equal(job.publisherImageChecks, 1);
    assert.equal(job.risingNavigations, 1);
  }
});

test("later snapshots retain a measured publisher cover until a wider preview arrives", async () => {
  const stored = record();
  const cover = "https://cdn.example/photo.jpg";
  let thumbnail = small;
  let lookups = 0;
  let measurements = 0;
  const handler = createFetchPosts({
    scrapePostsImpl: async () => Object.assign([{ data: record({ thumbnail }) }], { risingNavigations: 1 }),
    mongooseClient: { connect: async () => {} }, newPostModel: model([stored]), now: () => now, logger,
    imageSourceImpl: async (_post, { takePublisherRequest }) => {
      lookups += 1;
      return takePublisherRequest() ? cover : "";
    },
    fetchImageWidthImpl: async () => { measurements += 1; return 1280; },
  });
  const run = () => handler({ subreddit: "politics", scheduled: true });
  await run();
  for (thumbnail of [small, large, "https://preview.redd.it/story.jpg", "https://preview.redd.it/story.jpg?width=1280"]) {
    await run();
    assert.equal(stored.thumbnail, cover);
    assert.equal(stored.thumbnailMeasuredWidth, 1280);
  }
  thumbnail = "https://preview.redd.it/story.jpg?width=1600";
  await run();
  assert.equal(stored.thumbnail, thumbnail);
  assert.equal(stored.thumbnailMeasuredWidth, null);
  assert.equal(lookups, 1);
  assert.equal(measurements, 1);
});

test("a concurrent measurement protects a publisher cover during a scheduled snapshot", async () => {
  const cover = "https://cdn.example/photo.jpg";
  const stored = record({ thumbnail: cover });
  const posts = model([stored]);
  const write = posts.findOneAndUpdate;
  posts.findOneAndUpdate = async (filter, update) => {
    if (update.$set.thumbnail === large) stored.thumbnailMeasuredWidth = 1600;
    return write(filter, update);
  };
  const handler = createFetchPosts({
    scrapePostsImpl: async () => Object.assign([{ data: record({ thumbnail: large }) }], { risingNavigations: 1 }),
    mongooseClient: { connect: async () => {} }, newPostModel: posts, now: () => now, logger,
    imageSourceImpl: async () => assert.fail("No publisher lookup expected"),
  });
  await handler({ subreddit: "politics", scheduled: true });
  assert.equal(stored.thumbnail, cover);
  assert.equal(stored.thumbnailMeasuredWidth, 1600);
});

test("scheduled Reddit cooldown leaves images and freshness timestamps untouched", async () => {
  for (const key of ["readBackoffSeconds", "readBackoffStartedSeconds"]) {
    const fetchedAt = new Date(now.getTime() - 600_000);
    const posts = [
      record({ _id: "politics", sub: "politics", fetchedAt }),
      record({ _id: "news", sub: "news", fetchedAt, thumbnail: undefined }),
      record({ _id: "worldnews", sub: "worldnews", fetchedAt, thumbnail: large }),
    ];
    const checked = [];
    const events = [];
    const handler = createFetchPosts({
      scrapeBatchImpl: async () => { throw Object.assign(new Error("Reddit cooldown"), { [key]: 600 }); },
      mongooseClient: { connect: async () => {} }, newPostModel: model(posts), now: () => now,
      logger: { ...logger, log: (line) => events.push(JSON.parse(line)) },
      imageSourceImpl: async (post, options) => {
        assert.equal(options.publisherOnly, true);
        checked.push(post.sub);
        return "https://cdn.example/publisher-cover.jpg";
      },
      fetchImageWidthImpl: async () => 1200,
    });
    const result = await handler({ allFeeds: true, scheduled: true });
    assert.equal(result.status, "read_backoff");
    assert.deepEqual(checked, []);
    assert.deepEqual(posts.map((post) => post.thumbnail), [
      small, undefined, large,
    ]);
    assert.ok(posts.every((post) => post.fetchedAt === fetchedAt));
    const repairs = events.filter((event) => event.eventType === "PUBLISHER_IMAGE_BACKFILL_COMPLETED");
    assert.deepEqual(repairs, []);
    assert.equal(events.some((event) => event.eventType === "SCRAPER_JOB_COMPLETED"), false);
  }
});

test("manual publisher backfill caps work at ten records", async () => {
  const posts = Array.from({ length: 14 }, (_, id) => record({ _id: String(id), title: `Story ${id}`, thumbnail: undefined }));
  const handler = createFetchPosts({
    newPostModel: model(posts), mongooseClient: { connect: async () => {} }, logger, now: () => now,
    imageSourceImpl: async () => "",
  });
  const result = await handler({ publisherImageBackfill: true, subreddit: "politics" });
  assert.equal(result.candidates, 10);
  assert.equal(result.attempts, 10);
  assert.equal(result.updated, 0);
  assert.equal(posts.filter((post) => post.thumbnailQualityCheckedAt).length, 10);
});


test("a concurrent sharp upgrade survives optional writes from Reddit and publisher URLs", async () => {
  for (const candidate of ["https://external-preview.redd.it/story.jpg?width=640&s=fallback", "https://cdn.example/story.jpg"]) {
    const stored = record();
    const handler = createFetchPosts({
      scrapePostsImpl: async () => [{ data: record() }],
      imageSourceImpl: async () => { stored.thumbnail = large; return candidate; },
      mongooseClient: { connect: async () => {} }, newPostModel: model([stored]), logger, now: () => now,
    });
    await handler({ subreddit: "politics" });
    assert.equal(stored.thumbnail, large);
  }
});

test("targeted publisher backfill verifies one recent external post and skips the article fetch", async () => {
  const thumbnail = "https://cdn.example/public-story.jpg";
  const posts = [
    record({ _id: "selected", commentLink: "/r/politics/comments/abc/story/", thumbnailQualityCheckedAt: now }),
    record({ _id: "different", commentLink: "/r/politics/comments/abcd/story/" }),
    record({ _id: "wrongFeed", sub: "news", commentLink: "/r/news/comments/abc/story/" }),
    record({ _id: "old", commentLink: "/r/politics/comments/abc/story/", created_utc: now.getTime() / 1000 - 9 * 3600 }),
  ];
  const writes = [];
  const postModel = model(posts);
  const handler = createFetchPosts({
    newPostModel: { ...postModel, findOneAndUpdate: (...args) => { writes.push(args[0]); return postModel.findOneAndUpdate(...args); } },
    mongooseClient: { connect: async () => {} }, logger, now: () => now,
    imageSourceImpl: () => { throw new Error("Unexpected article fetch"); },
    scrapePostsImpl: () => { throw new Error("Unexpected Reddit read"); },
    fetchImageWidthImpl: async (url, options) => {
      assert.equal(url, thumbnail);
      assert.deepEqual(options, { publisherOnly: true, httpsOnly: true });
      return 1200;
    },
  });
  const event = { publisherImageBackfill: true, subreddit: "politics", publisherPostId: "abc", publisherImageUrl: thumbnail };
  const result = await handler(event);
  assert.equal(result.publisherPostId, "abc");
  assert.equal(result.candidates, 1);
  assert.equal(result.attempts, 1);
  assert.equal(result.updated, 1);
  assert.deepEqual(writes, [{ _id: "selected", thumbnail: small }]);
  assert.deepEqual(posts.map((post) => post.thumbnail), [thumbnail, small, small, small]);
  assert.equal((await handler(event)).candidates, 0);
});

test("targeted publisher backfill rejects unsafe input and preserves the existing cover on failed verification or a concurrent update", async () => {
  const stored = record({ commentLink: "/r/politics/comments/abc/story/" });
  let concurrent = false;
  const handler = createFetchPosts({
    newPostModel: model([stored]), mongooseClient: { connect: async () => {} }, logger, now: () => now,
    fetchImageWidthImpl: async () => {
      if (concurrent) stored.thumbnail = large;
      return concurrent ? 1200 : 140;
    },
  });
  const event = { publisherImageBackfill: true, subreddit: "politics", publisherPostId: "abc", publisherImageUrl: "https://cdn.example/public.jpg" };
  for (const publisherImageUrl of ["http://cdn.example/story.jpg", "https://cdn.example:8443/story.jpg",
    "https://user:password@cdn.example/story.jpg", "https://preview.redd.it/story.jpg", undefined]) {
    await assert.rejects(handler({ ...event, publisherImageUrl }), /public HTTPS/);
  }
  await assert.rejects(handler({ ...event, publisherImageBackfill: false }), /requires publisher image backfill/);
  assert.equal((await handler(event)).updated, 0);
  assert.equal(stored.thumbnail, small);
  assert.equal(stored.thumbnailQualityCheckedAt, undefined);
  concurrent = true;
  assert.equal((await handler(event)).updated, 0);
  assert.equal(stored.thumbnail, large);
});

for (const sub of ["politics", "news"]) {
  test(`scheduled ${sub} replaces an NBC station tile only with a verified story cover`, async () => {
    const tile = "https://media.nbcnewyork.com/2024/05/Tile-NBC-New-York.png?resize=1200%2C675";
    const url = "https://www.nbcnewyork.com/new-york/example-story/1234567/";
    const cover = "https://media.nbcnewyork.com/2026/01/example.jpg?fit=1200,800";
    const xml = `<rss xmlns:media="http://search.yahoo.com/mrss/"><channel><item><link>${url}</link><guid isPermaLink="false">1234567</guid><media:content url="${cover}" type="image/jpeg" medium="image"><media:thumbnail url="${cover}" width="1200" height="800"/></media:content></item></channel></rss>`;
    for (const width of [1200, 321, 320, null]) {
      const stored = record({ sub, domain: "nbcnewyork.com", url, thumbnail: tile, thumbnailMeasuredWidth: 1200 });
      const unrelated = record({
        sub, _id: "unrelated", domain: "nbcnewyork.com", url: "https://www.nbcnewyork.com/new-york/other-story/7654321/",
        thumbnail: "https://media.nbcnewyork.com/2026/01/other.jpg?fit=1200,800", thumbnailMeasuredWidth: 1200,
      });
      const requests = [];
      const probes = [];
      const handler = createFetchPosts({
        scrapePostsImpl: async () => Object.assign([{ data: { ...stored, thumbnail: tile } }], { risingNavigations: 1 }),
        mongooseClient: { connect: async () => {} }, newPostModel: model([stored, unrelated]), now: () => now, logger,
        imageSourceImpl: (post, options) => imageSource(post, {
          ...options, resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
          fetchImpl: async feed => {
            requests.push(feed);
            return { ok: true, status: 200, headers: new Headers({ "content-type": "application/rss+xml" }), text: async () => xml };
          },
        }),
        fetchImageWidthImpl: async image => { probes.push(image); return width; },
      });
      await handler({ subreddit: sub, scheduled: true });
      assert.equal(stored.thumbnail, width > 320 ? cover : tile);
      assert.equal(stored.thumbnailQualityCheckedAt.getTime(), now.getTime());
      assert.equal(unrelated.thumbnail, "https://media.nbcnewyork.com/2026/01/other.jpg?fit=1200,800");
      assert.equal(unrelated.thumbnailQualityCheckedAt, undefined);
      assert.deepEqual(requests, ["https://www.nbcnewyork.com/?rss=y"]);
      assert.deepEqual(probes, [cover]);
      await handler({ subreddit: sub, scheduled: true });
      assert.equal(stored.thumbnail, width > 320 ? cover : tile);
      assert.deepEqual(requests, ["https://www.nbcnewyork.com/?rss=y"]);
      assert.deepEqual(probes, [cover]);
    }
  });
}

test("NBC New York requires a unique matching feed link, story ID and publisher image", async () => {
  const url = "https://www.nbcnewyork.com/news/local/example/1234567";
  const tile = "https://media.nbcnewyork.com/2024/05/Tile-NBC-New-York.png";
  const photo = "https://media.nbcnewyork.com/2026/01/example.jpg?quality=85&#038;fit=1200,800";
  const entry = '<item><link>' + url + '/</link><guid>1234567</guid>' +
    '<media:content type="image/jpeg" medium="image" url="' + photo + '"/></item>';
  for (const item of [
    entry, entry + entry, entry.replace("local", "other"), entry.replace("<guid>1234567", "<guid>2345678"),
    entry.replace(photo, tile), entry.replace(photo, photo.replace("media.", "other.")),
    entry.replace(photo, photo.replace("https:", "http:")), entry.replace("image/jpeg", "video/mp4"),
  ]) {
    const calls = [];
    const options = {
      publisherOnly: true, takePublisherRequest: () => true,
      resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchImpl: async feed => {
        calls.push(feed);
        return { ok: true, headers: new Headers({ "content-type": "text/xml" }), text: async () => '<rss>' + item + '</rss>' };
      },
      fetchArticleImageImpl: async () => "unexpected article request",
    };
    for (const sub of ["politics", "news"]) {
      const result = await imageSource({ sub, url: url + "?ref=story", thumbnail: tile }, options);
      assert.equal(result, item === entry ? photo.replace("&#038;", "&") : "");
    }
    assert.deepEqual(calls, ["https://www.nbcnewyork.com/?rss=y"]);
  }
});

const apCacheUrl = "https://apnews.com/article/court-rules-on-media-access-0123456789abcdef0123456789abcdef";
const otherApArticle = apCacheUrl.slice(0, -1) + "0";
const apCachePhoto = "https://ic-cdn.flipboard.com/apnews.com/0123456789abcdef0123456789abcdef01234567/_xlarge.jpeg";
const apRssPhoto = apCachePhoto.replace("01234567/_xlarge", "89abcdef/_xlarge");
const apCachedPost = (overrides = {}) => record({
  _id: "ap-news", sub: "news", domain: "apnews.com", url: apCacheUrl, created_utc: now.getTime() / 1000 - 3600,
  author: "another-reader", title: "Court rules on access to media posts",
  thumbnail: apCachePhoto, thumbnailMeasuredWidth: 1200,
  thumbnailQualityCheckedAt: new Date(now.getTime() - 30 * 60 * 1000), ...overrides,
});

const apCacheFixture = {
  domain: "apnews.com", articleUrl: apCacheUrl,
  feedMedia: `<media:content medium="image" width="1200" url="${apRssPhoto}"/>`,
};

async function checkArticleCache(donors, measure = () => 960, { domain, articleUrl, feedMedia, startingThumbnail = small, lastCheck } = apCacheFixture) {
  const stored = record({ domain, url: articleUrl, thumbnail: startingThumbnail, thumbnailQualityCheckedAt: lastCheck });
  const requests = [];
  const probes = [];
  const events = [];
  const handler = createFetchPosts({
    scrapePostsImpl: async () => [{ data: { ...stored } }],
    mongooseClient: { connect: async () => {} }, newPostModel: model([stored, ...donors]), now: () => now,
    logger: { ...logger, log: line => events.push(JSON.parse(line)) },
    imageSourceImpl: (post, options) => imageSource(post, {
      ...options, resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchImpl: async url => {
        requests.push(url);
        return new Response(`<rss><item><link>${articleUrl}</link>${feedMedia}</item></rss>`, {
          headers: { "content-type": "application/rss+xml" },
        });
      },
    }),
    fetchImageWidthImpl: async (image, options) => {
      assert.equal(options.publisherOnly, true);
      probes.push(image);
      return measure(stored);
    },
  });
  await handler({ subreddit: "politics", scheduled: true });
  return { stored, requests, probes, job: events.find(event => event.eventType === "SCRAPER_JOB_COMPLETED") };
}

test("scheduled Politics reuses a recently measured exact AP cover from News", async () => {
  for (const width of [960, 320]) {
    const { stored, requests, probes, job } = await checkArticleCache([apCachedPost()], () => width);
    assert.equal(stored.thumbnail, apCachePhoto);
    assert.equal(stored.thumbnailMeasuredWidth, width);
    assert.deepEqual(requests, []);
    assert.deepEqual(probes, [apCachePhoto]);
    assert.equal(job.publisherLookups, 0);
    assert.equal(job.publisherImageChecks, 1);
  }
});

test("scheduled Politics falls back to AP RSS for unusable or conflicting cached covers", async () => {
  const cutoff = new Date(now.getTime() - 8 * 3600 * 1000);
  for (const [reason, donors] of [
    ["different article", [apCachedPost({ url: otherApArticle })]],
    ["same feed", [apCachedPost({ sub: "politics" })]],
    ["old post", [apCachedPost({ created_utc: cutoff.getTime() / 1000 })]],
    ["old measurement", [apCachedPost({ thumbnailQualityCheckedAt: cutoff })]],
    ["missing measurement", [apCachedPost({ thumbnailMeasuredWidth: undefined })]],
    ["small measurement", [apCachedPost({ thumbnailMeasuredWidth: 320 })]],
    ["untrusted host", [apCachedPost({ thumbnail: apCachePhoto.replace("flipboard.com", "flipboard.com.example") })]],
    ["wrong publisher path", [apCachedPost({ thumbnail: apCachePhoto.replace("/apnews.com/", "/example.com/") })]],
    ["undocumented image path", [apCachedPost({ thumbnail: apCachePhoto.replace("_xlarge.jpeg", "cover.jpeg") })]],
    ["conflicting photos", [apCachedPost(), apCachedPost({ _id: "ap-world", sub: "worldnews", thumbnail: apRssPhoto })]],
  ]) {
    const { stored, requests, probes, job } = await checkArticleCache(donors);
    assert.equal(stored.thumbnail, apRssPhoto, reason);
    assert.deepEqual(requests, ["https://flipboard.com/@associatedpress/politics-h8vn14lnz.rss"], reason);
    assert.deepEqual(probes, [apRssPhoto], reason);
    assert.equal(job.publisherLookups, 1, reason);
    assert.equal(job.publisherImageChecks, 1, reason);
  }
});

test("scheduled Politics keeps its preview when AP remeasurement fails or the article changes", async () => {
  for (const measure of [() => 140, () => null, post => {
    post.url = otherApArticle;
    return 960;
  }]) {
    const { stored, requests, probes, job } = await checkArticleCache([apCachedPost()], measure);
    assert.equal(stored.thumbnail, small);
    assert.deepEqual(requests, []);
    assert.deepEqual(probes, [apCachePhoto]);
    assert.equal(job.publisherImageChecks, 1);
    assert.equal(job.publisherCoversUpdated, 0);
  }
});

const politicoCacheUrl = "https://www.politico.com/news/2026/11/06/pentagon-releases-defense-report-01234567";
const politicoImageShard = "https://static.politico.com/ab/cd/0123456789abcdef0123456789ab/";
const politicoGettyPhoto = politicoImageShard + "https-delivery-gettyimages.com/downloads/123456";
const politicoRssPhoto = politicoImageShard + "rss-photo.jpg";
const politicoCacheFixture = {
  domain: "politico.com", articleUrl: politicoCacheUrl,
  feedMedia: `<media:content type="image/jpeg" url="${politicoRssPhoto}"><media:thumbnail url="${politicoRssPhoto}"/></media:content>`,
};
const politicoCachedPost = (overrides = {}) => record({
  _id: "politico-worldnews", sub: "worldnews", domain: "politico.com", url: politicoCacheUrl,
  created_utc: now.getTime() / 1000 - 3600, author: "another-reader", title: "Pentagon releases a report",
  thumbnail: politicoGettyPhoto, thumbnailMeasuredWidth: 1200,
  thumbnailQualityCheckedAt: new Date(now.getTime() - 30 * 60 * 1000), ...overrides,
});

const checkPoliticoArticleCache = (donors, measure, startingThumbnail = null) =>
  checkArticleCache(donors, measure, { ...politicoCacheFixture, startingThumbnail });

test("scheduled Politics remeasures an exact recent Politico cover from World News", async () => {
  for (const thumbnail of [politicoGettyPhoto, politicoImageShard + "photo.jpg", politicoImageShard + "graphic.png"]) {
    const { stored, requests, probes, job } = await checkPoliticoArticleCache([politicoCachedPost({ thumbnail })]);
    assert.equal(stored.thumbnail, thumbnail);
    assert.equal(stored.thumbnailMeasuredWidth, 960);
    assert.deepEqual(requests, []);
    assert.deepEqual(probes, [thumbnail]);
    assert.equal(job.publisherLookups, 0);
    assert.equal(job.publisherImageChecks, 1);
  }
});

test("scheduled Politics uses Defense RSS when a Politico donor is unusable or ambiguous", async () => {
  const stale = new Date(now.getTime() - 8 * 3600 * 1000);
  for (const [reason, donors] of [
    ["no donor", []],
    ["different article", [politicoCachedPost({ url: politicoCacheUrl.replace("01234567", "01234568") })]],
    ["missing measurement", [politicoCachedPost({ thumbnailMeasuredWidth: undefined })]],
    ["stale measurement", [politicoCachedPost({ thumbnailQualityCheckedAt: stale })]],
    ["generic graphic", [politicoCachedPost({ thumbnail: politicoImageShard + "politico-cms-shared-graphic-1120x629.jpg" })]],
    ["untrusted host", [politicoCachedPost({ thumbnail: politicoGettyPhoto.replace("static.politico.com", "static.politico.com.example") })]],
    ["untrusted protocol", [politicoCachedPost({ thumbnail: politicoGettyPhoto.replace("https:", "http:") })]],
    ["wrong image path", [politicoCachedPost({ thumbnail: politicoImageShard + "https-delivery-gettyimages.com/downloads/story" })]],
    ["conflicting photos", [politicoCachedPost(), politicoCachedPost({ _id: "politico-news", sub: "news", thumbnail: politicoRssPhoto })]],
  ]) {
    const { stored, requests, probes, job } = await checkPoliticoArticleCache(donors);
    assert.equal(stored.thumbnail, politicoRssPhoto, reason);
    assert.deepEqual(requests, ["https://rss.politico.com/defense.xml"], reason);
    assert.deepEqual(probes, [politicoRssPhoto], reason);
    assert.equal(job.publisherLookups, 1, reason);
    assert.equal(job.publisherImageChecks, 1, reason);
  }
});

test("scheduled Politics tries RSS when a Politico photo has no newer measurement", async () => {
  const lastCheck = new Date(now.getTime() - 2 * 3600 * 1000);
  const donor = politicoCachedPost({ thumbnailQualityCheckedAt: lastCheck });
  const result = await checkArticleCache([donor], undefined, { ...politicoCacheFixture, lastCheck });
  assert.deepEqual(result.requests, ["https://rss.politico.com/defense.xml"]);
  assert.deepEqual(result.probes, [politicoRssPhoto]);
});

test("scheduled Politics keeps the preview when Politico remeasurement fails or the article changes", async () => {
  for (const measure of [() => null, post => {
    post.url = politicoCacheUrl.replace("01234567", "01234568");
    return 960;
  }]) {
    const { stored, requests, probes, job } = await checkPoliticoArticleCache([politicoCachedPost()], measure, small);
    assert.equal(stored.thumbnail, small);
    assert.deepEqual(requests, []);
    assert.deepEqual(probes, [politicoGettyPhoto]);
    assert.equal(job.publisherImageChecks, 1);
    assert.equal(job.publisherCoversUpdated, 0);
  }
});

const nbcCacheUrl = "https://www.nbcnewyork.com/new-york/example-story/1234567/";
const nbcCacheTile = "https://media.nbcnewyork.com/2024/05/Tile-NBC-New-York.png";
const nbcCachePhoto = "https://media.nbcnewyork.com/2026/01/example.jpg?fit=1200,800";
const nbcCachedPost = (overrides = {}) => record({
  _id: "cached", sub: "politics", domain: "nbcnewyork.com", url: nbcCacheUrl,
  thumbnail: nbcCachePhoto, thumbnailMeasuredWidth: 1200, thumbnailQualityCheckedAt: now, ...overrides,
});

async function checkNbcCrossFeedCache(cached, width = 1200) {
  const stored = record({ sub: "news", domain: "nbcnewyork.com", url: nbcCacheUrl, thumbnail: nbcCacheTile });
  const feeds = [];
  const probes = [];
  const fallback = "https://media.nbcnewyork.com/2026/01/rss.jpg";
  const handler = createFetchPosts({
    scrapePostsImpl: async () => Object.assign([{ data: { ...stored } }], { risingNavigations: 1 }),
    mongooseClient: { connect: async () => {} }, logger, now: () => now,
    newPostModel: model([stored, ...cached]),
    imageSourceImpl: (post, options) => imageSource(post, {
      ...options, resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchImpl: async feed => {
        feeds.push(feed);
        return { ok: true, status: 200, headers: new Headers({ "content-type": "application/rss+xml" }),
          text: async () => `<rss><item><link>${nbcCacheUrl}</link><guid>1234567</guid><media:content url="${fallback}" type="image/jpeg" medium="image"/></item></rss>` };
      },
    }),
    fetchImageWidthImpl: async (image, options) => {
      probes.push(image);
      assert.equal(options.publisherOnly, true);
      return width;
    },
  });
  await handler({ subreddit: "news", scheduled: true });
  return { stored, feeds, probes, fallback };
}

test("scheduled News reuses a unique recent cross-feed NBC photo and verifies its width", async () => {
  for (const url of [nbcCacheUrl, nbcCacheUrl.slice(0, -1), nbcCacheUrl.replace("www.", ""),
    nbcCacheUrl.replace("www.", "").slice(0, -1)]) {
    const result = await checkNbcCrossFeedCache([nbcCachedPost({ url })]);
    assert.equal(result.stored.thumbnail, nbcCachePhoto);
    assert.deepEqual(result.feeds, []);
    assert.deepEqual(result.probes, [nbcCachePhoto]);
  }
  const duplicate = await checkNbcCrossFeedCache([nbcCachedPost(), nbcCachedPost({ _id: "duplicate", sub: "worldnews" })]);
  assert.equal(duplicate.stored.thumbnail, nbcCachePhoto);
  assert.deepEqual(duplicate.feeds, []);
});

test("scheduled News falls back to RSS for unusable or conflicting NBC cached covers", async () => {
  const cutoff = new Date(now.getTime() - 8 * 3600 * 1000);
  for (const cached of [
    [nbcCachedPost(), nbcCachedPost(), nbcCachedPost()],
    [nbcCachedPost({ thumbnail: nbcCacheTile })],
    [nbcCachedPost({ thumbnailMeasuredWidth: undefined })],
    [nbcCachedPost({ thumbnailMeasuredWidth: 320 })],
    [nbcCachedPost({ thumbnailQualityCheckedAt: undefined })],
    [nbcCachedPost({ thumbnailQualityCheckedAt: cutoff })],
    [nbcCachedPost({ created_utc: cutoff.getTime() / 1000 })],
    [nbcCachedPost({ sub: "news" })],
    [nbcCachedPost({ url: nbcCacheUrl.replace("example-story", "another-story") })],
    [nbcCachedPost({ thumbnail: nbcCachePhoto.replace("media.", "other.") })],
    [nbcCachedPost({ thumbnail: nbcCachePhoto.replace("https:", "http:") })],
    [nbcCachedPost({ thumbnail: nbcCachePhoto.replace("example.jpg", "example.mp4") })],
    [nbcCachedPost(), nbcCachedPost({ _id: "conflict", sub: "worldnews", thumbnail: nbcCachePhoto.replace("example.jpg", "other.jpg") })],
  ]) {
    const result = await checkNbcCrossFeedCache(cached);
    assert.deepEqual(result.feeds, ["https://www.nbcnewyork.com/?rss=y"]);
    assert.deepEqual(result.probes, [result.fallback]);
    assert.equal(result.stored.thumbnail, result.fallback);
  }
});

test("scheduled News keeps the NBC tile when a cached photo fails its fresh width check", async () => {
  for (const width of [null, 320]) {
    const result = await checkNbcCrossFeedCache([nbcCachedPost()], width);
    assert.equal(result.stored.thumbnail, nbcCacheTile);
    assert.deepEqual(result.feeds, []);
    assert.deepEqual(result.probes, [nbcCachePhoto]);
    assert.equal(result.stored.thumbnailQualityCheckedAt.getTime(), now.getTime());
  }
});

const bbcStoryPath = "/news/articles/c123456789abc";
const bbcStoryUrl = `https://www.bbc.com${bbcStoryPath}`;
const bbcCover = "https://ichef.bbci.co.uk/ace/branded_news/1200/cpsprodpb/abcd/live/01234567-89ab-11f2-a655-0123456789ab.jpg";
const bbcArticleCover = bbcCover.replace("01234567-", "89abcdef-");
const bbcCachedPost = (overrides = {}) => record({
  _id: "bbc-cached", title: "Another headline for this article", sub: "news", domain: "bbc.co.uk",
  url: `https://www.bbc.co.uk${bbcStoryPath}`, thumbnail: bbcCover,
  thumbnailMeasuredWidth: 1200, thumbnailQualityCheckedAt: now, ...overrides,
});

async function checkBbcArticleCache(cached, width = 640, thumbnailQualityCheckedAt, overrides = {}, otherPosts = []) {
  const stored = record({ sub: "news", domain: "bbc.com", url: bbcStoryUrl, thumbnailQualityCheckedAt, ...overrides });
  const requests = [];
  const probes = [];
  const events = [];
  const handler = createFetchPosts({
    scrapePostsImpl: async () => Object.assign([{ data: { ...stored } }], { risingNavigations: 1 }),
    mongooseClient: { connect: async () => {} }, newPostModel: model([stored, ...cached, ...otherPosts]), now: () => now,
    logger: { ...logger, log: line => events.push(JSON.parse(line)) },
    imageSourceImpl: (post, options) => imageSource(post, {
      ...options, resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchImpl: async url => {
        requests.push(url);
        return { ok: true, status: 200, headers: new Headers({ "content-type": "text/html" }),
          text: async () => `<meta property="og:image" content="${bbcArticleCover}">` };
      },
    }),
    fetchImageWidthImpl: async image => {
      probes.push(image);
      return typeof width === "function" ? width(stored) : width;
    },
  });
  await handler({ subreddit: "news", scheduled: true });
  return { stored, requests, probes, job: events.find(event => event.eventType === "SCRAPER_JOB_COMPLETED") };
}

test("scheduled BBC repair reuses an exact recent article cover and measures it again", async () => {
  for (const source of [bbcCachedPost(), bbcCachedPost({ sub: "worldnews", domain: "bbc.com", url: bbcStoryUrl })]) {
    const { stored, requests, probes, job } = await checkBbcArticleCache([source]);
    assert.equal(stored.thumbnail, bbcCover);
    assert.equal(stored.thumbnailMeasuredWidth, 640);
    assert.deepEqual(requests, []);
    assert.deepEqual(probes, [bbcCover]);
    assert.equal(job.publisherLookups, 0);
    assert.equal(job.publisherImageChecks, 1);
  }
});

test("scheduled BBC repair falls back to the article when cached covers are unusable or conflict", async () => {
  const stale = new Date(now.getTime() - 25 * 3600 * 1000);
  for (const [reason, cached] of [
    ["stale measurement", [bbcCachedPost({ thumbnailQualityCheckedAt: stale })]],
    ["stale post", [bbcCachedPost({ created_utc: stale.getTime() / 1000 })]],
    ["missing measurement", [bbcCachedPost({ thumbnailMeasuredWidth: undefined })]],
    ["different article ID", [bbcCachedPost({ url: bbcStoryUrl.replace("789abc", "789abd") })]],
    ["untrusted article host", [bbcCachedPost({ url: bbcStoryUrl.replace("bbc.com", "bbc.com.example.org") })]],
    ["untrusted image host", [bbcCachedPost({ thumbnail: bbcCover.replace("bbci.co.uk", "bbci.co.uk.example.org") })]],
    ["insecure image URL", [bbcCachedPost({ thumbnail: bbcCover.replace("https:", "http:") })]],
    ["non-photo path", [bbcCachedPost({ thumbnail: bbcCover.replace("/live/", "/static/") })]],
    ["conflicting covers", [bbcCachedPost(), bbcCachedPost({
      _id: "bbc-conflict", sub: "worldnews", domain: "bbc.com", url: bbcStoryUrl, thumbnail: bbcArticleCover,
    })]],
  ]) {
    const { stored, requests, probes } = await checkBbcArticleCache(cached);
    assert.deepEqual(requests, [bbcStoryUrl], reason);
    assert.deepEqual(probes, [bbcArticleCover], reason);
    assert.equal(stored.thumbnail, bbcArticleCover, reason);
  }
});

test("scheduled BBC retries use the article unless another card has a newer measurement", async () => {
  const lastCheck = new Date(now.getTime() - 2 * 3600 * 1000);
  const previous = bbcCachedPost({ thumbnailQualityCheckedAt: lastCheck });
  const retry = await checkBbcArticleCache([previous], 1200, lastCheck);
  assert.deepEqual(retry.requests, [bbcStoryUrl]);
  assert.equal(retry.stored.thumbnail, bbcArticleCover);
  const newer = await checkBbcArticleCache([bbcCachedPost()], 1200, lastCheck);
  assert.deepEqual(newer.requests, []);
  assert.equal(newer.stored.thumbnail, bbcCover);
});

test("scheduled BBC repair keeps the preview when a cached cover fails its fresh width check", async () => {
  for (const width of [null, 140]) {
    const { stored, requests, probes } = await checkBbcArticleCache([bbcCachedPost()], width);
    assert.equal(stored.thumbnail, small);
    assert.deepEqual(requests, []);
    assert.deepEqual(probes, [bbcCover]);
    assert.equal(stored.thumbnailQualityCheckedAt.getTime(), now.getTime());
  }
});

const bbcLegacyCover = "https://ichef.bbci.co.uk/news/1024/branded_news/abcd/live/01234567-89ab-11f2-a655-0123456789ab.jpg";
const legacyLastCheck = new Date(now.getTime() - 2 * 3600 * 1000);
const legacyBbcCover = { thumbnail: bbcLegacyCover, thumbnailMeasuredWidth: 1024 };

test("scheduled BBC upgrades remeasure the same cached photo for legacy and RSS covers", async () => {
  const cached = bbcCachedPost({ thumbnailQualityCheckedAt: new Date(legacyLastCheck.getTime() - 1000) });
  const rssCover = bbcCover.replace("/branded_news/1200/", "/standard/1024/");
  for (const thumbnail of [bbcLegacyCover, rssCover]) {
    const { stored, requests, probes, job } = await checkBbcArticleCache([cached], 1100, legacyLastCheck,
      { thumbnail, thumbnailMeasuredWidth: 1024 });
    assert.equal(stored.thumbnail, bbcCover);
    assert.equal(stored.thumbnailMeasuredWidth, 1100);
    assert.equal(stored.thumbnailQualityCheckedAt.getTime(), now.getTime());
    assert.deepEqual(requests, []);
    assert.deepEqual(probes, [bbcCover]);
    assert.equal(job.publisherLookups, 0);
    assert.equal(job.publisherImageChecks, 1);
    assert.equal(job.publisherCoversUpdated, 1);
  }
});

test("scheduled BBC legacy upgrades skip unconfirmed matches without fetching the article", async () => {
  const stale = new Date(now.getTime() - 25 * 3600 * 1000);
  for (const [reason, cached] of [
    ["different filename", [bbcCachedPost({ thumbnail: bbcArticleCover })]],
    ["different shard", [bbcCachedPost({ thumbnail: bbcCover.replace("/abcd/", "/dcba/") })]],
    ["different article", [bbcCachedPost({ url: bbcStoryUrl.replace("789abc", "789abd") })]],
    ["stale measurement", [bbcCachedPost({ thumbnailQualityCheckedAt: stale })]],
    ["stale post", [bbcCachedPost({ created_utc: stale.getTime() / 1000 })]],
    ["missing measurement", [bbcCachedPost({ thumbnailMeasuredWidth: undefined })]],
    ["no wider measurement", [bbcCachedPost({ thumbnailMeasuredWidth: 1024 })]],
    ["no cached cover", []],
  ]) {
    const { stored, requests, probes, job } = await checkBbcArticleCache(cached, 1200, legacyLastCheck, legacyBbcCover);
    assert.equal(stored.thumbnail, bbcLegacyCover, reason);
    assert.equal(stored.thumbnailMeasuredWidth, 1024, reason);
    assert.deepEqual(requests, [], reason);
    assert.deepEqual(probes, [], reason);
    assert.equal(job.publisherImageChecks, 0, reason);
  }
});

test("scheduled BBC upgrades skip stories that change during the width check", async () => {
  const changeStory = post => {
    post.url = bbcStoryUrl.replace("789abc", "789abd");
    return 1200;
  };
  const { stored, job, probes } = await checkBbcArticleCache([bbcCachedPost()], changeStory, legacyLastCheck, legacyBbcCover);
  assert.deepEqual(probes, [bbcCover]);
  assert.equal(stored.thumbnail, bbcLegacyCover);
  assert.equal(stored.thumbnailMeasuredWidth, 1024);
  assert.equal(job.publisherCoversUpdated, 0);
});

test("scheduled BBC legacy upgrades respect the cooldown", async () => {
  const recentCheck = new Date(now.getTime() - 30 * 60 * 1000);
  const { stored, requests, probes } = await checkBbcArticleCache([bbcCachedPost()], 1200, recentCheck, legacyBbcCover);
  assert.equal(stored.thumbnail, bbcLegacyCover);
  assert.equal(stored.thumbnailQualityCheckedAt.getTime(), recentCheck.getTime());
  assert.deepEqual(requests, []);
  assert.deepEqual(probes, []);
});

test("scheduled BBC legacy upgrades preserve the cover when remeasurement finds no improvement", async () => {
  for (const width of [1024, null]) {
    const { stored, requests, probes, job } = await checkBbcArticleCache([bbcCachedPost()], width, legacyLastCheck, legacyBbcCover);
    assert.equal(stored.thumbnail, bbcLegacyCover);
    assert.equal(stored.thumbnailMeasuredWidth, 1024);
    assert.equal(stored.thumbnailQualityCheckedAt.getTime(), now.getTime());
    assert.deepEqual(requests, []);
    assert.deepEqual(probes, [bbcCover]);
    assert.equal(job.publisherImageChecks, 1);
    assert.equal(job.publisherCoversUpdated, 0);
  }
});

test("scheduled BBC preview repairs get the image budget before legacy cover upgrades", async () => {
  const previews = ["bbc.com", "bbc.co.uk"].map((domain, index) => record({
    sub: "news", _id: `bbc-preview-${index}`, title: `BBC preview ${index}`, domain,
    url: `https://www.${domain}${bbcStoryPath.slice(0, -1)}${index}`,
    thumbnailQualityCheckedAt: new Date(now.getTime() - 90 * 60 * 1000),
  }));
  const { stored, requests, probes, job } = await checkBbcArticleCache(
    [bbcCachedPost()], 1200, legacyLastCheck, legacyBbcCover, previews
  );
  assert.ok(previews.every(post => post.thumbnail === bbcArticleCover));
  assert.equal(stored.thumbnail, bbcLegacyCover);
  assert.equal(stored.thumbnailQualityCheckedAt.getTime(), legacyLastCheck.getTime());
  assert.deepEqual(requests, previews.map(post => post.url));
  assert.deepEqual(probes, [bbcArticleCover, bbcArticleCover]);
  assert.equal(job.publisherLookups, 2);
  assert.equal(job.publisherImageChecks, 2);
  assert.equal(job.publisherCoversUpdated, 2);
});

test("scheduled BBC repairs share lookup and image limits across both BBC hosts", async () => {
  const posts = ["bbc.com", "bbc.co.uk", "bbc.co.uk"].map((domain, index) => record({
    sub: "news", _id: String(index), domain, title: "Story " + index,
    url: `https://www.${domain}${bbcStoryPath.slice(0, -1)}${index}`,
  }));
  const lookups = [];
  const probes = [];
  const handler = createFetchPosts({
    scrapePostsImpl: async () => Object.assign([{ data: posts[0] }], { risingNavigations: 1 }),
    mongooseClient: { connect: async () => {} }, newPostModel: model(posts), now: () => now, logger,
    imageSourceImpl: async (post, { takePublisherRequest }) => {
      if (!takePublisherRequest()) return "";
      lookups.push(post._id);
      return bbcCover;
    },
    fetchImageWidthImpl: async image => { probes.push(image); return 640; },
  });
  await handler({ subreddit: "news", scheduled: true });
  assert.deepEqual(lookups, ["0", "1"]);
  assert.deepEqual(probes, [bbcCover, bbcCover]);
  assert.equal(posts[2].thumbnailQualityCheckedAt, undefined);
});

test("scheduled World News replaces the CNN breaking news graphic only with a measured article photo", async () => {
  const url = "https://www.cnn.com/2026/12/11/politics/example-story";
  const graphic = "https://media.cnn.com/api/v1/images/stellar/prod/150325082132-social-gfx-breaking-news.jpg";
  const photo = "https://media.cnn.com/api/v1/images/stellar/prod/example.jpg?c=original";
  const rss = `<rss><channel><item><link>${url}</link><media:content medium="image" width="1600" url="${graphic}"/></item></channel></rss>`;
  const html = `<meta property="og:image" content="${graphic}?c=16x9&amp;q=w_800,c_fill">
    <script type="application/ld+json">[{"@type":"NewsArticle","image":[
      {"contentUrl":"${graphic}?c=original","width":"1600"},{"contentUrl":"${photo}","width":"1200"}
    ]}]</script>`;
  for (const width of [1200, 320, null]) {
    const stored = record({ sub: "worldnews", domain: "cnn.com", url,
      thumbnail: graphic + "?c=original", thumbnailMeasuredWidth: 1600 });
    const requests = [];
    const probes = [];
    const handler = createFetchPosts({
      scrapePostsImpl: async () => Object.assign([{ data: { ...stored } }], { risingNavigations: 1 }),
      mongooseClient: { connect: async () => {} }, newPostModel: model([stored]), now: () => now, logger,
      imageSourceImpl: (post, options) => imageSource(post, {
        ...options, resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
        fetchImpl: async target => {
          requests.push(target);
          return { ok: true, status: 200, headers: new Headers({ "content-type": target === url ? "text/html" : "application/rss+xml" }),
            text: async () => target === url ? html : rss };
        },
      }),
      fetchImageWidthImpl: async image => { probes.push(image); return width; },
    });
    await handler({ subreddit: "worldnews", scheduled: true });
    assert.deepEqual(requests, ["https://feeds.cnn.com/feed/faurecia/all.rss", url]);
    assert.deepEqual(probes, [photo]);
    assert.equal(stored.thumbnail, width > 320 ? photo : graphic + "?c=original");
    assert.equal(stored.thumbnailMeasuredWidth, width > 320 ? width : 1600);
  }
});

test("scheduled World News replaces the wide SBS logo only with a measured story photo", async () => {
  const url = "https://mnews.sbs.co.kr/english/article.do?newsId=N1000001234";
  const desktop = url.replace("mnews.", "news.");
  const canonical = desktop.replace("newsId=", "news_id=");
  const logo = "https://img.sbs.co.kr/news/logo/sbsnews_cover.png";
  const photo = "https://img.sbs.co.kr/newimg/news/20261106/123456789_1280.jpg";
  const unrelatedImage = "https://img.sbs.co.kr/news/logo/unrelated.png";

  for (const { candidate, width } of [
    { candidate: photo, width: 1280 },
    { candidate: photo, width: 320 },
    { candidate: photo, width: null },
    { candidate: unrelatedImage, width: 1280 },
  ]) {
    const stored = record({ sub: "worldnews", domain: "mnews.sbs.co.kr", url,
      thumbnail: logo, thumbnailMeasuredWidth: 1600 });
    const unrelated = record({ ...stored, _id: "unrelated-sbs", url: url.replace("1234", "5678"),
      thumbnail: unrelatedImage });
    const requests = [];
    const probes = [];
    const events = [];
    const html = `<head><link rel="canonical" href="${canonical}">
      <meta property="og:url" content="${canonical}">
      <meta property="og:image" content="${candidate}"></head>`;
    const handler = createFetchPosts({
      scrapePostsImpl: async () => Object.assign([{ data: { ...stored } }], { risingNavigations: 1 }),
      mongooseClient: { connect: async () => {} }, newPostModel: model([stored, unrelated]), now: () => now,
      logger: { ...logger, log: line => events.push(JSON.parse(line)) },
      imageSourceImpl: (post, options) => imageSource(post, {
        ...options,
        resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }],
        fetchImpl: async (target, { redirect }) => {
          requests.push({ target, redirect });
          return new Response(html, { headers: { "content-type": "text/html" } });
        },
      }),
      fetchImageWidthImpl: async (image, { onImageFailure }) => {
        probes.push(image);
        if (width === null) onImageFailure({ reason: "fetch_error", widthOutcome: "connect", noResponse: true });
        return width;
      },
    });

    await handler({ subreddit: "worldnews", scheduled: true });
    const replaced = candidate === photo && width > 320;
    assert.deepEqual(requests, [{ target: desktop, redirect: "manual" }]);
    assert.deepEqual(probes, candidate === photo ? [photo] : []);
    assert.equal(stored.thumbnail, replaced ? photo : logo);
    assert.equal(stored.thumbnailMeasuredWidth, replaced ? 1280 : 1600);
    if (width === null) {
      const rejection = events.find(event => event.eventType === "POST_IMAGE_BACKFILL_CANDIDATE_REJECTED");
      assert.equal(rejection.widthOutcome, "connect");
      assert.equal(rejection.noResponse, true);
      assert.equal(stored.thumbnailCandidate, undefined);
    }
    assert.equal(unrelated.thumbnail, unrelatedImage);
    assert.equal(unrelated.thumbnailQualityCheckedAt, undefined);
  }
});

const whmiSlug = "example-officials-review-council-funding";
const whmiUrl = `https://www.whmi.com/news/fox/${whmiSlug}`;
const whmiFoxUrl = `https://www.foxnews.com/us/${whmiSlug}`;
const whmiLogo = "https://whmi.com/img/whmilogo-og.png";
const whmiPhoto = "https://static.foxnews.com/foxnews.com/content/uploads/2026/12/test-example.jpg";
const whmiTitle = "Example officials review council funding";
const whmiHtml = `<meta property="og:title" content="${whmiTitle}">
  <meta property="og:url" content="${whmiFoxUrl}">
  <link rel="canonical" href="${whmiFoxUrl}">
  <meta property="og:image" content="${whmiPhoto}">`;

function scheduledWhmi({ width = 1280, html = whmiHtml } = {}) {
  const stored = record({ sub: "news", domain: "whmi.com", title: whmiTitle,
    url: whmiUrl, thumbnail: whmiLogo, thumbnailMeasuredWidth: 1536 });
  const unrelated = record({ sub: "news", _id: "unrelated-whmi", domain: "whmi.com",
    url: "https://www.whmi.com/news/fox/another-story",
    thumbnail: "https://whmi.com/img/another-story.jpg", thumbnailMeasuredWidth: 1536 });
  const requests = [];
  const probes = [];
  const fetchImpl = async (url, options) => {
    requests.push(url);
    assert.equal(url, whmiFoxUrl);
    assert.equal(options.redirect, "manual");
    return { ok: true, status: 200, headers: new Headers({ "content-type": "text/html" }),
      text: async () => html };
  };
  const handler = createFetchPosts({
    scrapePostsImpl: async () => Object.assign([{ data: { ...stored, thumbnail: whmiLogo } }], { risingNavigations: 1 }),
    mongooseClient: { connect: async () => {} }, newPostModel: model([stored, unrelated]), now: () => now, logger,
    imageSourceImpl: (post, options) => imageSource(post, { ...options, fetchImpl,
      resolveHostname: async () => [{ address: "93.184.216.34", family: 4 }] }),
    fetchImageWidthImpl: async (image, options) => {
      assert.equal(options.publisherOnly, true);
      probes.push(image);
      return width;
    },
  });
  return { stored, unrelated, requests, probes, run: () => handler({ subreddit: "news", scheduled: true }) };
}

test("scheduled News replaces a wide WHMI logo only with a measured story photo and preserves it", async () => {
  for (const width of [1280, 321, 320, 140, null]) {
    const run = scheduledWhmi({ width });
    await run.run();
    assert.equal(run.stored.thumbnail, width > 320 ? whmiPhoto : whmiLogo);
    assert.equal(run.stored.thumbnailMeasuredWidth, width > 320 ? width : 1536);
    assert.equal(run.stored.thumbnailQualityCheckedAt.getTime(), now.getTime());
    assert.equal(run.unrelated.thumbnail, "https://whmi.com/img/another-story.jpg");
    assert.equal(run.unrelated.thumbnailQualityCheckedAt, undefined);
    assert.deepEqual(run.requests, [whmiFoxUrl]);
    assert.deepEqual(run.probes, [whmiPhoto]);
    await run.run();
    assert.equal(run.stored.thumbnail, width > 320 ? whmiPhoto : whmiLogo);
    assert.deepEqual(run.requests, [whmiFoxUrl]);
    assert.deepEqual(run.probes, [whmiPhoto]);
  }
});

test("scheduled WHMI repair requires matching Fox title and both exact canonical declarations", async () => {
  for (const html of [
    whmiHtml.replace(`content="${whmiTitle}"`, 'content="A different story headline"'),
    whmiHtml.replace(`content="${whmiFoxUrl}"`, `content="${whmiFoxUrl}-other"`),
    whmiHtml.replace(`href="${whmiFoxUrl}"`, `href="${whmiFoxUrl}-other"`),
    whmiHtml.replace(`<meta property="og:title" content="${whmiTitle}">`, ""),
    whmiHtml.replace(`<meta property="og:url" content="${whmiFoxUrl}">`, ""),
    whmiHtml.replace(`<link rel="canonical" href="${whmiFoxUrl}">`, ""),
    whmiHtml.replace(whmiPhoto, whmiPhoto.replace("foxnews.com/", "foxnews.com.example/")),
    whmiHtml.replace(whmiPhoto, whmiLogo),
    whmiHtml + whmiHtml,
    whmiHtml.replace(`<meta property="og:image" content="${whmiPhoto}">`, ""),
  ]) {
    const run = scheduledWhmi({ html });
    await run.run();
    assert.equal(run.stored.thumbnail, whmiLogo);
    assert.equal(run.stored.thumbnailQualityCheckedAt.getTime(), now.getTime());
    assert.deepEqual(run.requests, [whmiFoxUrl]);
    assert.deepEqual(run.probes, []);
    await run.run();
    assert.deepEqual(run.requests, [whmiFoxUrl]);
    assert.deepEqual(run.probes, []);
  }
});

test("WHMI syndication shares the Fox lookup and image limits with direct Fox articles", async () => {
  const posts = [whmiUrl, whmiFoxUrl, whmiUrl + "-third"].map((url, i) =>
    record({ sub: "news", _id: String(i), title: "Story " + i, url, thumbnail: i === 1 ? small : whmiLogo }));
  const measured = [];
  const handler = createFetchPosts({
    scrapePostsImpl: async () => Object.assign([{ data: posts[0] }], { risingNavigations: 1 }),
    mongooseClient: { connect: async () => {} }, newPostModel: model(posts), now: () => now, logger,
    imageSourceImpl: async (post, { takePublisherRequest }) =>
      takePublisherRequest() ? "https://static.foxnews.com/" + post._id : "",
    fetchImageWidthImpl: async url => { measured.push(new URL(url).pathname); return 1280; },
  });
  await handler({ subreddit: "news", scheduled: true });
  assert.deepEqual(measured, ["/0", "/1"]);
  assert.equal(posts[2].thumbnailQualityCheckedAt, undefined);
});

test("known defaults stay eligible only on matching articles and never count as upgrades", async () => {
  for (const [url, thumbnail] of [
    ["https://www.vanhollen.senate.gov/news/videos/watch/example-speech", "https://www.vanhollen.senate.gov/assets/images/sharelogo.jpg"],
    ["https://www.newsday.com/news/nation/example-story-a12345", "https://assets.projects.newsday.com/logos/nd-fb-share-logo-600x315.jpg"],
    ["https://www.ynetnews.com/article/example", "https://ynet-pic1.yit.co.il/picserver6/wcm_upload/2025/08/28/example/global_defalt.png"],
    ["https://beyer.house.gov/news/documentsingle.aspx?DocumentID=1234", "https://beyer.house.gov/images/facebook-meta.jpg"],
    ["https://beyer.house.gov/news/documentsingle.aspx?DocumentID=1234", "https://beyer.house.gov/images/seal.png"],
  ]) {
    const stored = record({ url, thumbnail, thumbnailMeasuredWidth: 1200 });
    const other = record({ _id: "other", url: url.replace(".com/", ".com.example/").replace(".gov/", ".gov.example/"), thumbnail });
    const calls = [];
    const handler = createFetchPosts({
      scrapePostsImpl: async () => Object.assign([{ data: stored }], { risingNavigations: 1 }),
      mongooseClient: { connect: async () => {} }, newPostModel: model([stored, other]), now: () => now, logger,
      imageSourceImpl: async post => { calls.push(post.url); return thumbnail + "?v=2"; },
      fetchImageWidthImpl: async image => { calls.push(image); return 1800; },
    });
    await handler({ subreddit: "politics", scheduled: true });
    await handler({ subreddit: "politics", scheduled: true });
    assert.deepEqual(calls, [url]);
    assert.equal(stored.thumbnail, thumbnail);
    assert.equal(stored.thumbnailQualityCheckedAt.getTime(), now.getTime());
    assert.equal(other.thumbnailQualityCheckedAt, undefined);
    const meta = '<meta property="og:image" content="' + thumbnail + '">';
    assert.equal(extractMetaImage(meta, url, { publisherOnly: true }), "");
    const photo = "https://cdn.example/news/photo.jpg";
    assert.equal(extractMetaImage(meta + '<meta name="twitter:image" content="' + photo + '">', url, { publisherOnly: true }), photo);
  }
});

test("House metadata cannot substitute a seal for the default social image", () => {
  const url = "https://beyer.house.gov/news/documentsingle.aspx?DocumentID=1234";
  const defaults = '<meta property="og:image" content="/images/facebook-meta.jpg">' +
    '<meta name="twitter:image" content="https://beyer.house.gov/images/seal.png">';
  assert.equal(extractMetaImage(defaults, url, { publisherOnly: true }), "");
  const relative = '<meta property="og:image" content="/images/seal.png">' +
    '<main><a href="/images/other.jpg"><img src="/images/other.jpg" width="600" height="400"></a></main>';
  assert.equal(extractMetaImage(relative, url, { publisherOnly: true }), "");
});

test("Canadian Press World shares AP's hourly lookup and image limits", async () => {
  const urls = ["https://apnews.com/article/one", "https://www.thecanadianpressnews.ca/world/example/article.html",
    "https://apnews.com/article/three"];
  const posts = urls.map((url, i) => record({ sub: "worldnews", url, _id: String(i), title: "Story " + i }));
  const measured = [];
  const handler = createFetchPosts({
    scrapePostsImpl: async () => Object.assign([{ data: posts[0] }], { risingNavigations: 1 }),
    mongooseClient: { connect: async () => {} }, newPostModel: model(posts), now: () => now, logger,
    imageSourceImpl: async (post, { takePublisherRequest }) =>
      takePublisherRequest() ? "https://ic-cdn.flipboard.com/apnews.com/" + post._id : "",
    fetchImageWidthImpl: async url => { measured.push(url); return 980; },
  });
  await handler({ subreddit: "worldnews", scheduled: true });
  assert.equal(measured.length, 2);
  assert.equal(posts[1].thumbnailMeasuredWidth, 980);
  assert.equal(posts[2].thumbnailQualityCheckedAt, undefined);
});

test("preview age survives repeated writes and upgrades count only after a successful save", async () => {
  for (const accept of [true, false]) {
    const since = new Date(now.getTime() - 7200000);
    const stored = record({ ups: 100, domain: "example.org", url: "https://www.example.org/story", thumbnailPreviewSince: since });
    const db = model([stored]);
    const write = db.findOneAndUpdate;
    const events = [];
    let observed = false;
    db.findOneAndUpdate = async (filter, update) => {
      if (update.$set.thumbnail === small) {
        observed = update.$min?.thumbnailPreviewSince instanceof Date;
      }
      if (update.$set.thumbnailMeasuredWidth) {
        if (!accept) return null;
        if (update.$unset?.thumbnailPreviewSince) delete stored.thumbnailPreviewSince;
      }
      return write(filter, update);
    };
    const handler = createFetchPosts({
      scrapePostsImpl: async () => [{ data: { ...stored } }],
      mongooseClient: { connect: async () => {} }, newPostModel: db, now: () => now,
      logger: { ...logger, log: line => events.push(JSON.parse(line)) },
      imageSourceImpl: async () => "https://publisher.example/photo.jpg",
      fetchImageWidthImpl: async () => 1280,
    });
    await handler({ subreddit: "politics", scheduled: true });
    const snapshot = events.find(entry => entry.Operation === "covers");
    assert.equal(observed, true);
    assert.equal(stored.thumbnailPreviewSince, accept ? undefined : since);
    assert.equal(snapshot.CoverStuck, accept ? 0 : 1);
    assert.equal(snapshot.CoverUpgrades, Number(accept));
    publisherEvent(events, "example.org", { preview: accept ? undefined : [1], upgrades: [Number(accept)] });
  }
});

test("a failed snapshot leaves the scheduled job successful without false zero metrics", async () => {
  const events = [];
  const db = model([]);
  db.find = () => { throw new Error("read failed"); };
  const handler = createFetchPosts({
    scrapePostsImpl: async () => [{ data: record() }],
    mongooseClient: { connect: async () => {} }, newPostModel: db, now: () => now,
    logger: { log: line => events.push(JSON.parse(line)) },
  });
  await handler({ subreddit: "news", scheduled: true });
  assert.ok(events.some(entry => entry.eventType === "SCRAPER_JOB_COMPLETED" && entry.outcome === "success"));
  assert.ok(events.some(entry => entry.eventType === "COVER_SNAPSHOT_FAILED"));
  assert.ok(!events.some(entry => ["covers", "publisher"].includes(entry.Operation)));
});
