const assert = require("node:assert/strict");
const test = require("node:test");
const { coverSnapshot } = require("./coverMetrics");

const currentDate = new Date("2026-12-11T12:00:00Z");
const thumbnail = "https://external-preview.redd.it/story.jpg?width=140";
const args = { subreddit: "news", now: () => currentDate };
const modelWith = (...results) => {
  const calls = [];
  return {
    calls,
    async find(...parameters) {
      calls.push(parameters);
      const result = results.shift();
      if (result instanceof Error) throw result;
      return result;
    },
  };
};

test("snapshot counts current cards, measured widths, missing covers, and continuous tiny previews", async () => {
  const newPostModel = modelWith([
    { thumbnail, thumbnailPreviewSince: new Date("2026-12-11T11:00:00Z") },
    { thumbnail, thumbnailPreviewSince: new Date("2026-12-11T11:00:00.001Z") },
    { thumbnail, thumbnailMeasuredWidth: 320, thumbnailPreviewSince: new Date(0) },
    { thumbnail: "https://publisher.example/image", thumbnailMeasuredWidth: 140, thumbnailPreviewSince: new Date(0) },
    { thumbnail, thumbnailPreviewSince: "2026-12-10T00:00:00Z" },
    { thumbnail, thumbnailPreviewSince: new Date("invalid") },
    { thumbnail, thumbnailPreviewSince: new Date("2026-12-12T00:00:00Z") },
    { thumbnail: "default" },
    { thumbnail: "https://media.nbcnewyork.com/2026/12/Tile-NBC-New-York.png", thumbnailMeasuredWidth: 140 },
    { thumbnail: "https://assets.projects.newsday.com/logos/nd-fb-share-logo-600x315.jpg", thumbnailMeasuredWidth: 600 },
    { thumbnail: "https://publisher.example/unknown" },
    { thumbnail },
  ]);
  assert.deepEqual(await coverSnapshot({ ...args, newPostModel }), {
    CoverCards: 12, CoverTiny: 7, CoverStuck: 2, CoverMissing: 3,
  });
  assert.equal(newPostModel.calls.length, 1);
  assert.deepEqual(newPostModel.calls[0], [
    { upvoteCount: { $gt: 5 }, sub: "news", created_utc: { $gt: currentDate.getTime() / 1000 - 14400 } },
    { _id: 0, url: 1, thumbnail: 1, thumbnailMeasuredWidth: 1, thumbnailPreviewSince: 1 },
    { lean: true, sort: { upvoteCount: -1, created_utc: 1 }, limit: 20, maxTimeMS: 1000, timeoutMS: 1000 },
  ]);
});

test("overnight window matches the API and only an empty window uses the 72-hour fallback", async () => {
  const date = new Date("2026-12-11T10:59:59Z");
  const newPostModel = modelWith([], [{ thumbnail }]);
  assert.deepEqual(await coverSnapshot({ ...args, now: () => date, newPostModel }), {
    CoverCards: 1, CoverTiny: 1, CoverStuck: 0, CoverMissing: 0,
  });
  assert.equal(newPostModel.calls.length, 2);
  assert.equal(newPostModel.calls[0][0].created_utc.$gt, date.getTime() / 1000 - 28800);
  assert.equal(newPostModel.calls[1][0].created_utc.$gt, date.getTime() / 1000 - 72 * 60 * 60);
  assert.deepEqual(newPostModel.calls[1][2].sort, { created_utc: -1, upvoteCount: -1 });
});

test("both empty windows produce zero counts", async () => {
  const newPostModel = modelWith([], []);
  assert.deepEqual(await coverSnapshot({ ...args, newPostModel }), {
    CoverCards: 0, CoverTiny: 0, CoverStuck: 0, CoverMissing: 0,
  });
});

test("query failures propagate without further queries", async () => {
  const error = new Error("query failed");
  const newPostModel = modelWith(error);
  await assert.rejects(coverSnapshot({ ...args, newPostModel }), error);
  assert.equal(newPostModel.calls.length, 1);
  await assert.rejects(coverSnapshot({ ...args, newPostModel: modelWith([], error) }), error);
});

test("insufficient remaining time skips the query", async () => {
  const newPostModel = modelWith([]);
  assert.equal(await coverSnapshot({ ...args, newPostModel, deadline: currentDate.getTime() + 2999 }), null);
  assert.equal(newPostModel.calls.length, 0);
});

test("deadline is checked again before fallback and permits a bounded query at three seconds", async () => {
  const newPostModel = modelWith([]);
  let ticks = 0;
  const now = () => new Date(currentDate.getTime() + (ticks++ >= 2 ? 1 : 0));
  assert.equal(await coverSnapshot({ ...args, now, newPostModel, deadline: currentDate.getTime() + 3000 }), null);
  assert.equal(newPostModel.calls.length, 1);
  assert.equal(newPostModel.calls[0][2].timeoutMS, 1000);
  assert.equal(newPostModel.calls[0][2].maxTimeMS, 1000);
});

test("publisher samples group visible previews by article domain and exclude placeholders", async () => {
  const publisherSamples = new Map();
  const newPostModel = modelWith([
    { thumbnail, url: "https://news.example.co.uk/story?key=hidden", thumbnailPreviewSince: new Date(0) },
    { thumbnail, url: "https://www.example.co.uk/next" },
    { thumbnail, url: "https://other.org/story", thumbnailMeasuredWidth: 320 },
    { thumbnail: "default", url: "https://other.org/empty" },
    { thumbnail, url: "invalid", thumbnailPreviewSince: new Date("invalid") },
  ]);
  await coverSnapshot({ ...args, newPostModel, publisherSamples });
  assert.deepEqual([...publisherSamples], [
    ["example.co.uk", { PublisherPreview: [1, 0] }],
    ["other", { PublisherPreview: [0] }],
  ]);
});
