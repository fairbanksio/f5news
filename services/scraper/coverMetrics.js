const { getDomain } = require("tldts");
const { hasUsableThumbnail, imageUrlWidth, isGenericCover } = require("./imageSource");

// Each CloudWatch sample is binary. SampleCount gives the denominator and Sum the successes.
const recordPublisherSample = (samples, url, metric, value) => {
  if (!samples) return;
  const host = typeof url === "string" && URL.canParse(url) ? new URL(url).hostname : "";
  const publisher = getDomain(host) || "other";
  if (!samples.has(publisher)) samples.set(publisher, {});
  const values = samples.get(publisher);
  values[metric] ||= [];
  values[metric].push(Number(value));
};

const coverSnapshot = async ({ newPostModel, subreddit, now = () => new Date(), deadline, publisherSamples }) => {
  const currentDate = now();
  const currentSeconds = Math.floor(currentDate.getTime() / 1000);
  const hours = currentDate.getUTCHours();
  const filter = { upvoteCount: { $gt: 5 }, sub: subreddit };
  const projection = { _id: 0, url: 1, thumbnail: 1, thumbnailMeasuredWidth: 1, thumbnailPreviewSince: 1 };
  const query = async (lookbackSeconds, sort) => {
    const remaining = deadline === undefined ? Infinity : deadline - now().getTime();
    if (remaining < 3000) return null;
    const timeout = Math.min(1000, Math.floor(remaining - 2000));
    return newPostModel.find({ ...filter, created_utc: { $gt: currentSeconds - lookbackSeconds } }, projection, {
      lean: true, sort, limit: 20, maxTimeMS: timeout, timeoutMS: timeout,
    });
  };

  let posts = await query(hours >= 11 && hours <= 23 ? 14400 : 28800, { upvoteCount: -1, created_utc: 1 });
  if (posts === null) return null;
  if (posts.length === 0) {
    posts = await query(72 * 60 * 60, { created_utc: -1, upvoteCount: -1 });
    if (posts === null) return null;
  }

  const metrics = { CoverCards: posts.length, CoverTiny: 0, CoverStuck: 0, CoverMissing: 0 };
  for (const post of posts) {
    if (!hasUsableThumbnail(post.thumbnail) || isGenericCover(post.thumbnail)) {
      metrics.CoverMissing += 1;
      continue;
    }
    const measuredWidth = post.thumbnailMeasuredWidth;
    const width = Number.isFinite(measuredWidth) && measuredWidth > 0 ? measuredWidth : imageUrlWidth(post.thumbnail);
    if (width !== 140) continue;
    metrics.CoverTiny += 1;
    const stuck = post.thumbnailPreviewSince instanceof Date &&
      currentDate.getTime() - post.thumbnailPreviewSince.getTime() >= 60 * 60 * 1000;
    if (stuck) metrics.CoverStuck += 1;
    recordPublisherSample(publisherSamples, post.url, "PublisherPreview", stuck);
  }
  return metrics;
};

module.exports = { coverSnapshot, recordPublisherSample };
