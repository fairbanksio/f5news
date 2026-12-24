const assert = require("node:assert/strict");
const test = require("node:test");

test("fetchedAt defaults to each document's creation time", (t) => {
  const firstTime = Date.parse("2026-10-01T12:00:00Z");
  t.mock.timers.enable({ apis: ["Date"], now: firstTime });
  const Post = require("./models/post");
  const first = new Post();
  t.mock.timers.setTime(firstTime + 60000);
  const second = new Post();
  assert.equal(first.fetchedAt.getTime(), firstTime);
  assert.equal(second.fetchedAt.getTime(), firstTime + 60000);
});

test("explicit fetchedAt values are preserved", () => {
  const Post = require("./models/post");
  const observedAt = new Date("2026-09-01T12:00:00Z");
  assert.equal(new Post({ fetchedAt: observedAt }).fetchedAt.getTime(), observedAt.getTime());
});

test("thumbnail quality metadata is excluded from ordinary post queries", () => {
  const Post = require("./models/post");
  assert.equal(Post.schema.path("thumbnailPreviewSince").options.select, false);
  assert.equal(Post.schema.path("thumbnailQualityCheckedAt").options.select, false);
  assert.equal(Post.schema.path("thumbnailMeasuredWidth").options.select, false);
});

test("optional thumbnail candidates remain public alongside the original thumbnail", () => {
  const Post = require("./models/post");
  const thumbnail = "https://external-preview.redd.it/cover.jpg?width=140";
  const thumbnailCandidate = "https://i.cbc.ca/ais/example/full/max/0/default.jpg";
  const post = new Post({ thumbnail, thumbnailCandidate });
  assert.equal(post.toObject().thumbnail, thumbnail);
  assert.equal(post.toObject().thumbnailCandidate, thumbnailCandidate);
  assert.equal(new Post({ thumbnail }).thumbnailCandidate, undefined);
  assert.notEqual(Post.schema.path("thumbnailCandidate").options.select, false);
  assert.equal(Post.schema.path("thumbnailMeasuredWidth").options.select, false);
  assert.equal(Post.schema.path("thumbnailQualityCheckedAt").options.select, false);
});
