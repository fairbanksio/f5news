const { coverSnapshot, recordPublisherSample } = require("./coverMetrics");
const { getDomain } = require("tldts");
const { probeRedditOAuth } = require("./oauth-probe");
const mongoose = require("./db");
const { errorFields, sanitizeImageFailure, sanitizeUrl } = require("./telemetry");
const newPost = require("./models/newPost");
const supportedSubreddits = require("../posts/subreddits.json");
const { scrapePosts, scrapeBatch } = require("./browser-source");
const { inspectSession } = require("./browser-session");
const { captureChallenge } = require("./challenge-capture");
const {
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
  asiaEconomyId,
  apArticlePath,
  politicoPath,
  politicoPhoto,
  bbcArticlePath,
  bbcPhoto,
  nbcNewYorkPath,
  nbcNewYorkPhoto,
  fetchImageWidth,
  imageSource,
  redditImageSource,
  mapWithConcurrency,
} = require("./imageSource");

const IMAGE_SOURCE_CONCURRENCY = 10;
const IMAGE_METRIC_NAMESPACE = "F5News/Scraper";
const IMAGE_BACKFILL_CONCURRENCY = 5;
const IMAGE_BACKFILL_LIMIT = 25;
const PUBLISHER_BACKFILL_LIMIT = 10;
const SCHEDULED_PUBLISHER_LOOKUP_LIMIT = 3;
const HOURLY_PUBLISHER_LOOKUP_LIMIT = 5;
const HOURLY_PER_PUBLISHER_LIMIT = 2;
const isHourlyFeed = subreddit => ["news", "worldnews"].includes(subreddit);
const PUBLISHER_BACKFILL_TIMEOUT_MS = 45_000;
const PUBLISHER_BACKFILL_MIN_REMAINING_MS = 13_000;
const IMAGE_BACKFILL_LOOKBACK_SECONDS = 8 * 60 * 60;
const IMAGE_QUALITY_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const POLITICS_COOLDOWN_GRACE_MS = 5_000;
const MISSING_COVER_RETRY_MINUTES = 30;
const BBC_NEWS_PHOTO = /^https:\/\/ichef\.bbci\.co\.uk\/(?:news\/\d+\/branded_news|ace\/standard\/1024\/cpsprodpb)\/([a-f0-9]+\/live\/[a-f0-9-]+\.jpg)$/;

const persistenceOptions = (options, deadline) => {
  if (!deadline) return options;
  const remaining = deadline - Date.now();
  if (remaining < 1000) throw new Error("Batch persistence deadline exceeded");
  return { ...options, maxTimeMS: Math.min(5000, remaining - 500), timeoutMS: Math.min(10000, remaining - 250) };
};

const getPostDomain = (data) => data.domain || "unknown";

const getPostId = (data) => {
  if (data.id || data.name) {
    return data.id || data.name;
  }

  if (data._id) {
    return data._id.toString ? data._id.toString() : String(data._id);
  }

  return "";
};

const getPostUrl = (data) => data.url_overridden_by_dest || data.url || "";

const shouldTrackImageResolution = (data) => {
  return !data.is_self && !data.is_video && Boolean(getPostUrl(data));
};

const logStructured = (logger, payload) => {
  if (payload._aws || payload.eventType === "POST_BATCH") {
    logger.log(JSON.stringify(payload));
    return;
  }
  const severity = /ERROR|FAILED/.test(payload.eventType) ? "error" : /MISSING/.test(payload.eventType) || payload.outcome === "degraded" ? "warn" : "info";
  const output = logger[severity === "info" ? "log" : severity] || logger.log;
  output.call(logger, JSON.stringify({ ...payload, severity }));
};

const createImageFailureDiagnostics = (secrets = []) => {
  const failures = [];

  return {
    failures,
    options: {
      onArticleImageFailure: (failure) => {
        failures.push(sanitizeImageFailure(failure, secrets));
      },
    },
  };
};

const imageFailureLogFields = (diagnostics) => {
  if (!diagnostics.failures.length) {
    return {};
  }

  return {
    imageResolutionFailures: diagnostics.failures.slice(-3),
  };
};

const createImageResolutionMetrics = (subreddit, operation) => ({
  subreddit,
  operation,
  attempts: 0,
  resolved: 0,
  missing: 0,
  errors: 0,
  dependencyFailures: 0,
  updateErrors: 0,
});

const logImageResolutionMetrics = (logger, metrics) => {
  if (metrics.attempts === 0) {
    return;
  }

  logStructured(logger, {
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [
        {
          Namespace: IMAGE_METRIC_NAMESPACE,
          Dimensions: [["Service", "Subreddit", "Operation"]],
          Metrics: [
            {
              Name: "PostImageResolutionAttempts",
              Unit: "Count",
            },
            {
              Name: "PostImageResolutionResolved",
              Unit: "Count",
            },
            {
              Name: "PostImageResolutionMissing",
              Unit: "Count",
            },
            {
              Name: "PostImageResolutionErrors",
              Unit: "Count",
            },
            { Name: "PostImageDependencyFailures", Unit: "Count" },
          ],
        },
      ],
    },
    Service: "scraper",
    Subreddit: metrics.subreddit,
    Operation: metrics.operation,
    PostImageResolutionAttempts: metrics.attempts,
    PostImageResolutionResolved: metrics.resolved,
    PostImageResolutionMissing: metrics.missing,
    PostImageResolutionErrors: metrics.errors,
    PostImageDependencyFailures: metrics.dependencyFailures,
  });
};

const createPostKey = (data) => ({
  title: data.title,
  author: data.author,
  created_utc: data.created_utc,
});

const imageWorkKey = (post) => JSON.stringify(createPostKey(post));

const missingThumbnailFilter = () => ({
  $or: [
    { thumbnail: { $exists: false } },
    { thumbnail: null },
    { thumbnail: "" },
    { thumbnail: { $in: ["default", "self", "spoiler", "nsfw", "image"] } },
    { thumbnail: { $regex: REDDIT_LINK_PLACEHOLDER.source, $options: "i" } },
  ],
});

// Match the normal posts API window, including the change between four and eight hours.
const feedCutoffAt = time => Math.floor(time / 1000) - (new Date(time).getUTCHours() >= 11 ? 4 : 8) * 3600;

const visibleCoverIds = async (newPostModel, subreddit, currentTime, cutoff, nextCutoff, onReadError) => {
  const read = (after, sort) => newPostModel.find(
    { sub: subreddit, upvoteCount: { $gt: 5 }, created_utc: { $gt: after } },
    { _id: 1, created_utc: 1, thumbnail: 1 },
    { lean: true, sort, limit: 20, maxTimeMS: 1000, timeoutMS: 1000 }
  );
  try {
    // Rank before filtering by cover quality, just like the public feed.
    const visible = await read(cutoff, { upvoteCount: -1, created_utc: 1 });
    if (!visible.length) {
      const fallback = await read(Math.floor(currentTime / 1000) - 72 * 3600, { created_utc: -1, upvoteCount: -1 });
      return { fallbackIds: fallback.map(post => post._id) };
    }
    if (subreddit === "politics" && nextCutoff > cutoff) {
      return { expiringIds: visible.filter(post => post.created_utc <= nextCutoff && !hasUsableThumbnail(post.thumbnail))
        .map(post => post._id) };
    }
  } catch (error) {
    onReadError(error);
  }
  return {};
};

const findMissingThumbnailPosts = async (
  newPostModel,
  subreddit,
  { now = () => new Date(), lookbackSeconds = IMAGE_BACKFILL_LOOKBACK_SECONDS, deadline, onReadError, publisherOnly = false, publisherTarget, useWaitOrder = false, singleScheduledFeed = false, limit } = {}
) => {
  const currentTime = now().getTime();
  const createdAfter = Math.floor(currentTime / 1000) - lookbackSeconds;
  // A scheduled run can reach the queue a few seconds earlier than the previous check finished.
  let checkedBefore = currentTime - IMAGE_QUALITY_CHECK_INTERVAL_MS;
  if (singleScheduledFeed && isHourlyFeed(subreddit)) checkedBefore = Math.ceil(checkedBefore / 60_000) * 60_000;
  if (singleScheduledFeed && subreddit === "politics") checkedBefore += POLITICS_COOLDOWN_GRACE_MS;
  const qualityCooldown = { $or: [
    { thumbnailQualityCheckedAt: null },
    { thumbnailQualityCheckedAt: { $lt: new Date(checkedBefore) } },
  ] };
  const feedCutoff = feedCutoffAt(currentTime);
  let expiringIds = [];
  let fallbackIds = [];
  if (publisherOnly && singleScheduledFeed && useWaitOrder && !publisherTarget) {
    // Ignore differences of a few seconds within the same scheduled minute.
    // The same interval bounds eligibility and cooldown to one early try per visibility window.
    const minute = Math.floor(currentTime / 60_000);
    const nextCutoff = feedCutoffAt((minute + MISSING_COVER_RETRY_MINUTES) * 60_000);
    ({ expiringIds = [], fallbackIds = [] } =
      await visibleCoverIds(newPostModel, subreddit, currentTime, feedCutoff, nextCutoff, onReadError));
    if (expiringIds.length) {
      const retryBefore = new Date((minute - MISSING_COVER_RETRY_MINUTES + 1) * 60_000);
      qualityCooldown.$or.push({
        _id: { $in: expiringIds }, ...missingThumbnailFilter(), thumbnailQualityCheckedAt: { $lt: retryBefore },
      });
    }
  }
  const recent = { created_utc: { $gt: createdAfter } };
  const filter = {
    sub: subreddit,
    ...(fallbackIds.length ? { _id: { $in: fallbackIds } } : recent),
    is_self: { $ne: true },
    is_video: { $ne: true },
    url: { $exists: true, $ne: "" },
    $or: [
      ...missingThumbnailFilter().$or,
      ...(publisherOnly && singleScheduledFeed ? [{
        url: { $regex: "^https://www\\.bbc\\.(?:com|co\\.uk)/news/articles/[a-z0-9]{13}/?(?:[?#].*)?$" },
        thumbnail: { $regex: BBC_NEWS_PHOTO.source }, thumbnailMeasuredWidth: { $gt: 320 },
      }] : []),
      ...(publisherOnly && useWaitOrder ? GENERIC_COVERS.map(({ article, image }) => ({
        thumbnail: { $regex: image.source, $options: "i" },
        url: { $regex: article.source, $options: article.flags },
      })) : []),
      { $and: [
        { thumbnail: { $regex: SMALL_THUMBNAIL_PATTERN, $options: "i" } },
        { is_gallery: { $ne: true } },
        { post_hint: { $nin: ["image", "rich:video"] } },
        ...(!publisherTarget ? [qualityCooldown] : []),
      ] },
    ],
    ...(publisherOnly ? {
      is_gallery: { $ne: true },
      rpan_video: { $ne: true },
      post_hint: { $in: [null, "", "link"] },
      url: { $regex: "^https?://(?!(?:[a-z0-9-]+\\.)*(?:reddit\\.com|redd\\.it|redditmedia\\.com|redditstatic\\.com)\\.?(?:[:/?#]|$))", $options: "i" },
      ...(publisherTarget ? { commentLink: { $regex: `^/r/${subreddit}/comments/${publisherTarget.postId}(?:/[^?#]*)?$` } } : { $and: [qualityCooldown] }),
    } : {}),
  };

  if (fallbackIds.length) {
    // Give older visible cards one check. Never restart hourly retries for an old story.
    filter.$and.push({ $or: [recent, { thumbnailQualityCheckedAt: null }] });
  }
  if (useWaitOrder) {
    return newPostModel.aggregate([
      { $match: filter },
      { $set: {
        // Spend spare checks on wider BBC photos only after missing and low-quality covers.
        bbcUpgrade: { $regexMatch: { input: { $ifNull: ["$thumbnail", ""] }, regex: BBC_NEWS_PHOTO.source } },
        expiringMissing: { $in: ["$_id", expiringIds] },
        inFeedWindow: { $and: [{ $gt: ["$created_utc", feedCutoff] }, { $gt: ["$upvoteCount", 5] }] },
        coverWaitSince: { $ifNull: ["$thumbnailQualityCheckedAt", { $toDate: { $multiply: ["$created_utc", 1000] } }] },
      } },
      { $sort: { bbcUpgrade: 1, expiringMissing: -1, inFeedWindow: -1, coverWaitSince: 1, created_utc: 1, _id: 1 } },
      { $limit: limit },
      { $unset: ["bbcUpgrade", "expiringMissing", "inFeedWindow", "coverWaitSince"] },
    ]).option(persistenceOptions({}, deadline));
  }

  let query = newPostModel.find(filter);
  if (typeof query.sort === "function") {
    query = query.sort({ created_utc: -1 });
  }

  if (typeof query.limit === "function") {
    query = query.limit(limit);
  }
  if (deadline && typeof query.setOptions === "function") query = query.setOptions(persistenceOptions({}, deadline));

  return query;
};

const updatePostThumbnail = (newPostModel, data, thumbnail, { qualityCheckedAt, measuredWidth, thumbnailCandidate, deadline, expectedThumbnail, hasExpectedThumbnail = false } = {}) => {
  const postKey = data._id ? { _id: data._id } : createPostKey(data);
  const fields = {};
  if (qualityCheckedAt) {
    postKey.thumbnail = data.thumbnail === undefined ? { $exists: false } : data.thumbnail;
    if (apArticlePath(data.url) || politicoPath(data.url)) postKey.url = data.url;
    if (data.thumbnailMeasuredWidth > 320 && BBC_NEWS_PHOTO.test(data.thumbnail)) {
      postKey.url = data.url;
      postKey.thumbnailMeasuredWidth = data.thumbnailMeasuredWidth;
    }
    fields.thumbnailQualityCheckedAt = qualityCheckedAt;
    if (thumbnailCandidate || data.thumbnailCandidate) fields.thumbnailCandidate = thumbnailCandidate || null;
  }
  if (thumbnail) {
    if (isGenericCover(thumbnail) && hasUsableThumbnail(expectedThumbnail)) return null;
    const candidateWidth = imageUrlWidth(thumbnail);
    const storedWidth = imageUrlWidth(expectedThumbnail);
    if (hasExpectedThumbnail && candidateWidth && storedWidth && candidateWidth < storedWidth) return null;
    if (hasExpectedThumbnail) {
      // Keep the measured cover unless the listing supplies a wider preview.
      postKey.thumbnail = expectedThumbnail === undefined ? { $exists: false } : expectedThumbnail;
      postKey.$and = [{ $or: [
        { thumbnailMeasuredWidth: null },
        ...(candidateWidth ? [{ thumbnailMeasuredWidth: { $lt: candidateWidth } }] : []),
      ] }];
      fields.thumbnailMeasuredWidth = null;
    }
    if (measuredWidth) fields.thumbnailMeasuredWidth = measuredWidth;
    fields.thumbnail = thumbnail;
    if (!isSmallRedditThumbnail(thumbnail) && getPostDomain(data) === "cbc.ca") fields.thumbnailCandidate = null;
    if (isSmallRedditThumbnail(thumbnail)) {
      // A low-resolution fallback must not replace a better image from another run.
      postKey.$or = [...missingThumbnailFilter().$or, { thumbnail: { $regex: SMALL_THUMBNAIL_PATTERN, $options: "i" } }];
    }
  }

  // A repeat listing must not reset the age of an unchanged 140px preview.
  const update = { $set: fields };
  const width = measuredWidth ?? (thumbnail ? imageUrlWidth(thumbnail) : data.thumbnailMeasuredWidth ?? imageUrlWidth(data.thumbnail));
  if (width === 140) update.$min = { thumbnailPreviewSince: qualityCheckedAt || new Date() };
  else if (thumbnail && imageUrlWidth(hasExpectedThumbnail ? expectedThumbnail : data.thumbnail) === 140) {
    update.$unset = { thumbnailPreviewSince: 1 };
  }

  return newPostModel.findOneAndUpdate(
    postKey,
    update,
    persistenceOptions({ upsert: false }, deadline)
  );
};

// Callbacks report exhausted failures, never retries that later recover.
const dependencyFailed = (diagnostics) => diagnostics.failures.some((failure) =>
  ["http_status", "request_timeout", "empty_response", "body_read_error", "body_read_timeout", "fetch_error", "redirect_missing_location", "too_many_redirects"].includes(failure.reason)
);

const resolvePostImage = async (post, subreddit, operation, metrics, imageSourceImpl, logger, secrets = [], { deadline, job, publisherOnly = false, takePublisherRequest, remainingPublisherRequests, onCbcImage } = {}) => {
  if (deadline && deadline - Date.now() < 6000) {
    if (job) job.optionalImagesDeferred = true;
    return "";
  }
  const storedThumbnail = job?.storedThumbnails?.get(imageWorkKey(post));
  const sourceThumbnail = redditImageSource(post);
  if (hasUsableThumbnail(storedThumbnail) && !isSmallRedditThumbnail(storedThumbnail)) {
    const storedWidth = imageUrlWidth(storedThumbnail);
    const candidateWidth = imageUrlWidth(sourceThumbnail);
    if (storedWidth && candidateWidth && candidateWidth < storedWidth) return "";
    return hasUsableThumbnail(sourceThumbnail) && !isSmallRedditThumbnail(sourceThumbnail) && sourceThumbnail !== storedThumbnail ? sourceThumbnail : "";
  }
  if (hasUsableThumbnail(storedThumbnail) && (!hasUsableThumbnail(sourceThumbnail) || isSmallRedditThumbnail(sourceThumbnail))) post = { ...post, thumbnail: storedThumbnail };
  if (job) {
    job.imageAttemptedKeys ||= new Set();
    job.imageAttemptedKeys.add(imageWorkKey(post));
  }
  const diagnostics = createImageFailureDiagnostics(secrets);
  let thumbnail = post.thumbnail || "";
  let resolutionError;
  const tracked = shouldTrackImageResolution(post);
  if (tracked) metrics.attempts += 1;
  try {
    thumbnail = await imageSourceImpl(post, { ...diagnostics.options, preferArticleImage: operation === "scrape" || isSmallRedditThumbnail(post.thumbnail),
      ...(deadline ? { timeoutMs: publisherOnly ? 2000 : 1000, maxTransientRetries: 0, maxRedirects: 1 } : {}),
      ...(publisherOnly ? { publisherOnly } : {}),
      ...(takePublisherRequest ? { allowRssFallback: false, takePublisherRequest, remainingPublisherRequests, onCbcImage } : {}) });
  } catch (error) {
    resolutionError = error;
    if (publisherOnly) thumbnail = "";
    if (tracked) metrics.errors += 1;
  }
  const exhaustedDependency = tracked && dependencyFailed(diagnostics);
  if (exhaustedDependency) metrics.dependencyFailures += 1;
  const resolved = hasUsableThumbnail(thumbnail);
  if (tracked) metrics[resolved ? "resolved" : "missing"] += 1;
  if (resolutionError || (tracked && !resolved) || (resolved && exhaustedDependency)) {
    const prefix = operation === "backfill" ? "POST_IMAGE_BACKFILL" : "POST_IMAGE_RESOLUTION";
    logStructured(logger, {
      eventType: `${prefix}_${resolutionError ? "ERROR" : resolved ? "DEGRADED" : "MISSING"}`,
      ...(resolved && exhaustedDependency && !resolutionError ? { outcome: "degraded" } : {}),
      subreddit, domain: getPostDomain(post), postId: getPostId(post),
      postUrl: sanitizeUrl(getPostUrl(post)), title: post.title,
      ...(resolutionError ? errorFields(resolutionError, secrets) : { redditThumbnail: hasUsableThumbnail(post.thumbnail) ? sanitizeUrl(post.thumbnail) : post.thumbnail || "" }),
      ...imageFailureLogFields(diagnostics),
    });
  }
  return resolved ? thumbnail : "";
};

const saveOptionalThumbnail = async (newPostModel, post, thumbnail, subreddit, operation, metrics, logger, secrets = [], options = {}) => {
  try {
    const identity = imageWorkKey(post);
    const expectations = options.job?.thumbnailExpectations;
    const written = await updatePostThumbnail(newPostModel, post, thumbnail, {
      ...options,
      ...(expectations?.has(identity) ? { hasExpectedThumbnail: true, expectedThumbnail: expectations.get(identity) } : {}),
    });
    if (written && thumbnail && options.job) {
      expectations?.set(identity, thumbnail);
      options.job.storedThumbnails ||= new Map();
      options.job.storedThumbnails.set(identity, thumbnail);
    }
    return Boolean(written && thumbnail);
  } catch (error) {
    metrics.updateErrors += 1;
    logStructured(logger, {
      eventType: "POST_IMAGE_UPDATE_ERROR", subreddit, operation,
      postId: getPostId(post), domain: getPostDomain(post), ...errorFields(error, secrets),
    });
    return false;
  }
};

const apFlipboardPhoto = value =>
  /^https:\/\/ic-cdn\.flipboard\.com\/apnews\.com\/[a-f0-9]{40}\/_xlarge\.jpeg$/.test(value) ? value : "";

const articleVariants = (origins, path) => origins.flatMap(origin => [origin + path, origin + path + "/"]);

const photoSource = (url, bbcPath, tileArticlePath) => {
  if (bbcPath) return {
    urls: articleVariants(["https://www.bbc.com", "https://www.bbc.co.uk"], bbcPath),
    photo: bbcPhoto, stage: "bbc_photo_query",
  };
  if (tileArticlePath) return {
    urls: articleVariants(["https://www.nbcnewyork.com", "https://nbcnewyork.com"], tileArticlePath),
    photo: nbcNewYorkPhoto, stage: "nbc_photo_query",
  };
  if (apArticlePath(url)) return { urls: [url], photo: apFlipboardPhoto, stage: "ap_photo_query" };
  if (politicoPath(url)) return { urls: [url], photo: politicoPhoto, stage: "politico_photo_query" };
};

// Recheck a recently measured photo only when the exact story has one unambiguous image.
const recentPublisherPhoto = async (newPostModel, { urls, photo }, { subreddit, post, bbcAsset, now, deadline }) => {
  const after = now().getTime() - IMAGE_BACKFILL_LOOKBACK_SECONDS * 1000;
  // After a failed recheck, let the publisher route run unless another card has a newer measurement.
  const lastCheck = post.thumbnailQualityCheckedAt;
  const needsNewer = photo === politicoPhoto || (photo === bbcPhoto && !bbcAsset);
  const measuredAfter = needsNewer && lastCheck > after ? lastCheck : new Date(after);
  const rows = await newPostModel.find({
    ...(photo !== bbcPhoto ? { sub: { $ne: subreddit } } : {}),
    url: { $in: urls }, created_utc: { $gt: Math.floor(after / 1000) },
    thumbnailQualityCheckedAt: { $gt: measuredAfter },
    thumbnailMeasuredWidth: { $gt: bbcAsset ? post.thumbnailMeasuredWidth : 320 },
  }, { thumbnail: 1 }, persistenceOptions({ lean: true }, deadline)).limit(3);
  if (rows.length === 3) return "";
  const photos = new Set(rows.map(row => photo(row.thumbnail)).filter(Boolean));
  if (photos.size !== 1) return "";
  const [candidate] = photos;
  return !bbcAsset || candidate.endsWith("/" + bbcAsset) ? candidate : "";
};

const backfillMissingPostImages = async (
  subreddit,
  { imageSourceImpl = imageSource, fetchImageWidthImpl = fetchImageWidth, logger = console, newPostModel = newPost, now = () => new Date(), redactionValues = [], deadline, job, publisherOnly = false, publisherTarget,
    limit = publisherTarget ? 1 : publisherOnly ? PUBLISHER_BACKFILL_LIMIT : IMAGE_BACKFILL_LIMIT,
    publisherRequestBudget } = {}
) => {
  const metrics = createImageResolutionMetrics(subreddit, "backfill");
  let posts;
  try {
    posts = await findMissingThumbnailPosts(newPostModel, subreddit, {
      now, deadline, publisherOnly, publisherTarget, limit,
      onReadError: error => logStructured(logger, {
        eventType: "POST_IMAGE_BACKFILL_ERROR", subreddit, stage: "visible_covers", ...errorFields(error, redactionValues),
      }),
      useWaitOrder: Boolean(publisherRequestBudget), singleScheduledFeed: publisherRequestBudget?.singleScheduledFeed,
    });
  } catch (error) {
    logStructured(logger, { eventType: "POST_IMAGE_BACKFILL_ERROR", subreddit, stage: "backfill_query", ...errorFields(error, redactionValues) });
    return { ...metrics, queryErrors: 1 };
  }
  if (publisherOnly) {
    posts = (posts || []).slice(0, limit);
    metrics.candidates = posts.length;
    metrics.updated = 0;
  }
  await mapWithConcurrency(posts || [], publisherRequestBudget ? 1 : IMAGE_BACKFILL_CONCURRENCY, async (post) => {
    if (publisherRequestBudget?.remainingImageChecks === 0) return;
    if (deadline && deadline - Date.now() < (publisherOnly ? PUBLISHER_BACKFILL_MIN_REMAINING_MS : 6000)) {
      if (job) job.optionalImagesDeferred = true;
      return;
    }
    if (!shouldTrackImageResolution(post) || job?.imageAttemptedKeys?.has(imageWorkKey(post))) return;
    if (publisherOnly && (!isExternalLinkPost(post) || !isPublisherUrl(getPostUrl(post)))) return;
    const qualityCheck = hasUsableThumbnail(post.thumbnail);
    const articleUrl = getPostUrl(post);
    const generic = publisherRequestBudget && isGenericCover(post.thumbnail, articleUrl);
    const tileArticlePath = generic && NBC_NY_TILE.test(post.thumbnail) && nbcNewYorkPath(articleUrl);
    const bbcPath = publisherRequestBudget && bbcArticlePath(articleUrl);
    const bbcAsset = bbcPath && post.thumbnailMeasuredWidth > 320 && BBC_NEWS_PHOTO.exec(post.thumbnail)?.[1];
    if (qualityCheck && ((!generic && !bbcAsset && !isSmallRedditThumbnail(post.thumbnail)) || !isExternalLinkPost(post))) return;
    if (publisherTarget) metrics.attempts += 1;
    const publisher = publisherRequestBudget?.usageFor(publisherBudgetUrl(articleUrl, post.thumbnail));
    if (publisher && publisher.imageChecks >= publisherRequestBudget.perPublisher) return;
    let deferred = false;
    const takePublisherRequest = publisherRequestBudget && (() => {
      // RSS misses and article redirects draw from the same publisher's allowance.
      if (!publisherRequestBudget.remaining || publisher.lookups >= publisherRequestBudget.perPublisher) {
        deferred = true;
        return false;
      }
      publisher.lookups += 1;
      publisherRequestBudget.remaining -= 1;
      return true;
    });
    let cbcImage;
    let cachedPhoto;
    const cacheSource = publisherRequestBudget && photoSource(articleUrl, bbcPath, tileArticlePath);
    if (cacheSource) {
      try {
        cachedPhoto = await recentPublisherPhoto(newPostModel, cacheSource, { subreddit, post, bbcAsset, now, deadline });
      } catch (error) {
        logStructured(logger, { eventType: "POST_IMAGE_BACKFILL_ERROR", subreddit, stage: cacheSource.stage, ...errorFields(error, redactionValues) });
      }
    }
    if (bbcAsset && !cachedPhoto) return;
    const source = cachedPhoto ? () => cachedPhoto : imageSourceImpl;
    // Share the existing 2 s article and 1.5 s image windows. A short head read leaves time for the photo.
    const asiaDeadline = publisherOnly && publisherRequestBudget && !publisherTarget && asiaEconomyId(articleUrl)
      ? Date.now() + 3500 : null;
    const thumbnail = publisherTarget?.imageUrl || await resolvePostImage(post, subreddit, "backfill", metrics, source, logger, redactionValues, {
      deadline, job, publisherOnly, takePublisherRequest,
      remainingPublisherRequests: publisherRequestBudget && (() =>
        Math.min(publisherRequestBudget.remaining, publisherRequestBudget.perPublisher - publisher.lookups)),
      onCbcImage: (url, source) => { cbcImage = { url, source }; },
    });
    if (deferred) return;
    if (qualityCheck || publisherOnly) {
      let measuredWidth = null;
      let thumbnailCandidate;
      if (thumbnail && thumbnail !== post.thumbnail && !isGenericCover(thumbnail) && (!publisherOnly || isPublisherUrl(thumbnail))) {
        const priorWidth = post.thumbnailMeasuredWidth ?? imageUrlWidth(post.thumbnail) ?? 320;
        const imageTimeoutMs = asiaDeadline ? Math.min(2000, asiaDeadline - Date.now()) : undefined;
        if (imageTimeoutMs <= 0) return;
        if (publisherRequestBudget) {
          publisher.imageChecks += 1;
          publisherRequestBudget.remainingImageChecks -= 1;
        }
        let widthFailure;
        let noResponse = false;
        let widthOutcome = "unknown";
        const onImageFailure = ({ reason, status, noResponse: disconnected, widthOutcome: outcome }) => {
          noResponse = disconnected === true;
          if (["connect", "timeout", "certificate", "response", "transport", "process"].includes(outcome)) widthOutcome = outcome;
          else if (reason === "request_timeout") widthOutcome = "timeout";
          else if (status) widthOutcome = "response";
          if (noResponse && !status && ["request_timeout", "fetch_error"].includes(reason) &&
              qualityCheck && thumbnail === cbcImage?.url && priorWidth <= 320) thumbnailCandidate = thumbnail;
          if (["request_timeout", "fetch_error", "http_status"].includes(reason)) {
            widthFailure = { reason, ...(Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : {}) };
          }
        };
        const widthOptions = publisherOnly
          ? { publisherOnly: true, ...(publisherTarget ? { httpsOnly: true } : { onImageFailure }) }
          : undefined;
        if (imageTimeoutMs) Object.assign(widthOptions, { imageTimeoutMs, noImageRedirects: true });
        const replacementWidth = await fetchImageWidthImpl(thumbnail, widthOptions);
        const imageWidth = Number.isFinite(replacementWidth) && replacementWidth > 0 ? replacementWidth : null;
        // A placeholder can be wider than the actual story photo.
        if (imageWidth !== null && imageWidth > (generic ? 320 : priorWidth)) measuredWidth = imageWidth;
        if (publisherOnly && !measuredWidth) {
          logStructured(logger, {
            eventType: thumbnailCandidate ? "POST_IMAGE_BACKFILL_BROWSER_CHECK" : "POST_IMAGE_BACKFILL_CANDIDATE_REJECTED",
            subreddit, domain: getPostDomain(post), postId: getPostId(post),
            reason: imageWidth === null ? widthFailure?.reason || "image_width_unavailable" : "image_not_larger",
            ...(widthFailure ? { imageResolutionFailures: [widthFailure] } : {}),
            ...(getPostDomain(post) === "cbc.ca" ? {
              imageSource: thumbnail === cbcImage?.url ? cbcImage.source : "unverified",
            } : {}),
            ...(["cbc.ca", "mnews.sbs.co.kr"].includes(getPostDomain(post)) ? {
              noResponse, widthOutcome: imageWidth === null ? widthOutcome : "measured",
            } : {}),
            priorWidth, imageWidth,
          });
        }
      }
      if (publisherTarget) {
        metrics[measuredWidth ? "resolved" : "missing"] += 1;
        if (!measuredWidth) return;
      }
      const preview = !generic && (post.thumbnailMeasuredWidth ?? imageUrlWidth(post.thumbnail)) === 140;
      const updated = await saveOptionalThumbnail(newPostModel, post, measuredWidth ? thumbnail : null, subreddit, "backfill", metrics, logger, redactionValues, { qualityCheckedAt: now(), measuredWidth, thumbnailCandidate, deadline });
      if (publisherOnly && updated) metrics.updated += 1;
      if (publisherOnly && preview) {
        const upgraded = updated && measuredWidth > 140;
        if (upgraded) metrics.previewUpgrades = (metrics.previewUpgrades || 0) + 1;
        recordPublisherSample(job?.publisherSamples, articleUrl, "PublisherUpgrade", upgraded);
      }
      return;
    }
    if (thumbnail) await saveOptionalThumbnail(newPostModel, post, thumbnail, subreddit, "backfill", metrics, logger, redactionValues, { deadline });
  });
  logImageResolutionMetrics(logger, metrics);
  return metrics;
};

const insertNewPosts = (
  newPosts,
  subreddit,
  { imageSourceImpl = imageSource, logger = console, newPostModel = newPost, job = {}, redactionValues = [], coreOnly = false, deadline } = {}
) => {
  logStructured(logger, { eventType: "POST_BATCH", subreddit, count: newPosts.length });
  const imageMetrics = createImageResolutionMetrics(subreddit, "scrape");
  // Fill array with promises
  const insertPromises = mapWithConcurrency(
    newPosts,
    IMAGE_SOURCE_CONCURRENCY,
    async (value) => {
      const postUpdate = {
        $set: {
          title: value.data.title,
          domain: value.data.domain,
          url: value.data.url,
          commentLink: value.data.permalink,
          author: value.data.author,
          created_utc: value.data.created_utc,
          upvoteCount: value.data.ups,
          commentCount: value.data.num_comments,
          fetchedAt: new Date(),
          post_hint: value.data.post_hint,
          is_video: value.data.is_video,
          media: value.data.media,
          is_gallery: value.data.is_gallery,
          gallery_data: value.data.gallery_data,
          media_metadata: value.data.media_metadata,
          is_self: value.data.is_self,
          selftext: value.data.selftext,
          selftext_html: value.data.selftext_html,
          upvote_ratio: value.data.upvote_ratio,
          rpan_video: value.data.rpan_video,
          sub: subreddit,
        },
      };

      if (value.data.partialGallery) {
        const { gallery_data, media_metadata, is_gallery } = postUpdate.$set;
        delete postUpdate.$set.gallery_data;
        delete postUpdate.$set.media_metadata;
        delete postUpdate.$set.is_gallery;
        if (gallery_data && media_metadata) postUpdate.$setOnInsert = { gallery_data, media_metadata, is_gallery };
      }

      const postKey = createPostKey(value.data);
      const storedPost = await newPostModel.findOneAndUpdate(postKey, postUpdate, persistenceOptions({ upsert: true }, deadline));
      job.thumbnailExpectations ||= new Map();
      job.thumbnailExpectations.set(imageWorkKey(value.data), storedPost?.thumbnail);
      if (hasUsableThumbnail(storedPost?.thumbnail)) {
        job.storedThumbnails ||= new Map();
        job.storedThumbnails.set(imageWorkKey(value.data), storedPost.thumbnail);
      }
      job.savedCount = (job.savedCount || 0) + 1;
      if (coreOnly) {
        const thumbnail = redditImageSource(value.data);
        if (hasUsableThumbnail(thumbnail)) await saveOptionalThumbnail(newPostModel, value.data, thumbnail, subreddit, "scrape", imageMetrics, logger, redactionValues, { deadline, job });
        return null;
      }
      const thumbnail = await resolvePostImage(value.data, subreddit, "scrape", imageMetrics, imageSourceImpl, logger, redactionValues, { job });
      if (thumbnail) await saveOptionalThumbnail(newPostModel, value.data, thumbnail, subreddit, "scrape", imageMetrics, logger, redactionValues, { job });
      return null;
    }
  );

  return insertPromises.finally(() => {
    job.scrapeImages = imageMetrics;
    logImageResolutionMetrics(logger, imageMetrics);
  });
};

const finishFeed = ({ job, subreddit, stage, terminalError, startedAt, event, context, logger, redactionValues, sourceStatus, failureFields = {} }) => {
  const imageCounts = [job.scrapeImages, job.backfillImages].filter(Boolean);
  const degraded = job.sessionRenewalDeferred === true || job.optionalImagesDeferred === true || imageCounts.some((metrics) => metrics.missing || metrics.errors || metrics.dependencyFailures || metrics.updateErrors || metrics.queryErrors);
  const outcome = terminalError ? "failed" : degraded ? "degraded" : "success";
  logStructured(logger, {
    eventType: terminalError ? "SCRAPER_JOB_FAILED" : "SCRAPER_JOB_COMPLETED",
    subreddit, stage, trigger: event.scheduled === true ? "schedule" : "manual", outcome,
    durationMs: Date.now() - startedAt, requestId: context.awsRequestId || "",
    fetchedCount: job.fetchedCount, savedCount: job.savedCount,
    ...(Number.isSafeInteger(job.risingNavigations) ? { risingNavigations: job.risingNavigations } : {}),
    ...(Number.isSafeInteger(job.publisherLookups) ? {
      publisherLookups: job.publisherLookups, publisherCoversUpdated: job.publisherCoversUpdated,
      publisherImageChecks: job.publisherImageChecks,
      peakPublisherLookups: job.peakPublisherLookups, peakPublisherImageChecks: job.peakPublisherImageChecks,
    } : {}),
    ...(job.sessionMode ? { sessionMode: job.sessionMode, sessionGeneration: job.sessionGeneration } : {}),
    ...(job.sessionRenewalDeferred ? { sessionRenewalDeferred: true } : {}),
    ...(job.optionalImagesDeferred ? { optionalImagesDeferred: true } : {}),
    ...(sourceStatus ? { sourceStatus, ...failureFields } : {}),
    imageAttempts: imageCounts.reduce((count, metrics) => count + metrics.attempts, 0),
    imageResolved: imageCounts.reduce((count, metrics) => count + metrics.resolved, 0),
    imageMissing: imageCounts.reduce((count, metrics) => count + metrics.missing, 0),
    imageErrors: imageCounts.reduce((count, metrics) => count + metrics.errors, 0),
    imageDependencyFailures: imageCounts.reduce((count, metrics) => count + metrics.dependencyFailures, 0),
    imageUpdateErrors: imageCounts.reduce((count, metrics) => count + metrics.updateErrors, 0),
    backfillQueryErrors: job.backfillImages?.queryErrors || 0,
    heapUsedMb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
    ...(terminalError ? errorFields(terminalError, redactionValues) : {}),
  });
  return { subreddit, outcome, fetchedCount: job.fetchedCount, savedCount: job.savedCount,
    sessionMode: job.sessionMode, sessionGeneration: job.sessionGeneration };
};

const validBatchChildren = (children, subreddit) => Array.isArray(children) && children.length > 0 && children.length <= 25 && children.every((child) => {
  const data = child?.data;
  return child?.kind === "t3" && data && !Array.isArray(data) && /^[a-z0-9]+$/.test(data.id || "") &&
    ["title", "domain", "author", "url", "permalink"].every((field) => typeof data[field] === "string" && data[field].trim()) &&
    data.subreddit === subreddit && Number.isSafeInteger(data.created_utc) && data.created_utc >= 0 &&
    Number.isSafeInteger(data.ups) && Number.isSafeInteger(data.num_comments) && data.num_comments >= 0;
}) && new Set(children.map((child) => child.data.id)).size === children.length;

const batchFailureFields = (failure) => {
  const fields = {};
  const reasons = ["invalid_data", "input_file_invalid", "root_cookie_expired", "root_cookie_missing", "restore_exception", "navigation_network_error", "navigation_http_rejected", "navigation_rate_limited", "feed_cookie_missing", "feed_timeout", "feed_blocked", "feed_challenge"];
  if (reasons.includes(failure?.sessionReason)) fields.sessionReason = failure.sessionReason;
  if (Number.isInteger(failure?.httpStatus) && failure.httpStatus >= 400 && failure.httpStatus <= 599) fields.httpStatus = failure.httpStatus;
  if (Number.isInteger(failure?.retryAfterSeconds) && failure.retryAfterSeconds >= 0 && failure.retryAfterSeconds <= 86400) fields.retryAfterSeconds = failure.retryAfterSeconds;
  return fields;
};

const persistBatchImages = async (feed, dependencies, deadline) => {
  const { imageSourceImpl, logger, newPostModel, redactionValues, now } = dependencies;
  if (deadline - Date.now() < 6000) { feed.job.optionalImagesDeferred = true; return; }
  const metrics = createImageResolutionMetrics(feed.subreddit, "scrape");
  metrics.updateErrors = feed.job.scrapeImages?.updateErrors || 0;
  try {
    await mapWithConcurrency(feed.children, IMAGE_SOURCE_CONCURRENCY, async ({ data }) => {
      const thumbnail = await resolvePostImage(data, feed.subreddit, "scrape", metrics, imageSourceImpl, logger, redactionValues, { deadline, job: feed.job });
      if (thumbnail) await saveOptionalThumbnail(newPostModel, data, thumbnail, feed.subreddit, "scrape", metrics, logger, redactionValues, { deadline, job: feed.job });
    });
  } finally {
    feed.job.scrapeImages = metrics;
    logImageResolutionMetrics(logger, metrics);
  }
  if (deadline - Date.now() < 6000) { feed.job.optionalImagesDeferred = true; return; }
  feed.job.backfillImages = await backfillMissingPostImages(feed.subreddit, { imageSourceImpl, logger, newPostModel, now, redactionValues, deadline, job: feed.job });
};

const logCoverSnapshot = async (feed, dependencies, deadline) => {
  const { logger, now, newPostModel } = dependencies;
  const { subreddit, job } = feed;
  try {
    const publisherSamples = feed.publisherSamples || new Map();
    const inventory = await coverSnapshot({ newPostModel, subreddit, now, deadline, publisherSamples });
    if (!inventory) return;
    const timestamp = now().getTime();
    const counts = { ...inventory, CoverUpgrades: job.previewUpgrades || 0, CoverRepairs: job.publisherCoversUpdated || 0 };
    logStructured(logger, {
      _aws: {
        Timestamp: timestamp,
        CloudWatchMetrics: [{
          Namespace: IMAGE_METRIC_NAMESPACE,
          Dimensions: [["Service", "Subreddit", "Operation"]],
          Metrics: [...Object.keys(counts).map(Name => ({ Name, Unit: "Count" })), { Name: "CoverSnapshot", Unit: "Seconds" }],
        }],
      },
      Service: "scraper", Subreddit: subreddit, Operation: "covers",
      CoverSnapshot: Math.floor(timestamp / 1000), ...counts,
    });
    for (const [Publisher, samples] of publisherSamples) {
      logStructured(logger, {
        _aws: {
          Timestamp: timestamp,
          CloudWatchMetrics: [{
            Namespace: IMAGE_METRIC_NAMESPACE,
            Dimensions: [["Service", "Subreddit", "Operation", "Publisher"]],
            Metrics: Object.keys(samples).map(Name => ({ Name, Unit: "Count" })),
          }],
        },
        Service: "scraper", Subreddit: subreddit, Operation: "publisher", Publisher, ...samples,
      });
    }
  } catch {
    // Missing telemetry must neither fail a refresh nor report an empty feed.
    logStructured(logger, { eventType: "COVER_SNAPSHOT_FAILED", subreddit });
  }
};

const repairScheduledCovers = async (feeds, dependencies, deadline) => {
  // Hourly jobs run one feed at a time. A batch keeps its shared three-lookup budget.
  const singleScheduledFeed = feeds.length === 1;
  const hourly = singleScheduledFeed && isHourlyFeed(feeds[0].subreddit);
  const limit = hourly ? HOURLY_PUBLISHER_LOOKUP_LIMIT : SCHEDULED_PUBLISHER_LOOKUP_LIMIT;
  const publishers = new Map();
  const publisherRequestBudget = {
    singleScheduledFeed,
    remaining: limit,
    remainingImageChecks: limit,
    usageFor(articleUrl) {
      const host = new URL(articleUrl).hostname;
      const domain = getDomain(host) || host;
      if (!publishers.has(domain)) publishers.set(domain, { lookups: 0, imageChecks: 0 });
      return publishers.get(domain);
    },
  };
  for (const feed of feeds) {
    const { remaining, remainingImageChecks } = publisherRequestBudget;
    if (!remaining || !remainingImageChecks || deadline - Date.now() < PUBLISHER_BACKFILL_MIN_REMAINING_MS) break;
    publishers.clear();
    publisherRequestBudget.perPublisher = isHourlyFeed(feed.subreddit)
      ? HOURLY_PER_PUBLISHER_LIMIT : SCHEDULED_PUBLISHER_LOOKUP_LIMIT;
    feed.publisherSamples = new Map();
    const job = { publisherSamples: feed.publisherSamples };
    // Later candidates may have cached feed images even when all lookup slots are used.
    const options = { ...dependencies, deadline, job, publisherOnly: true, publisherRequestBudget };
    const metrics = await backfillMissingPostImages(feed.subreddit, options);
    feed.job.publisherLookups = remaining - publisherRequestBudget.remaining;
    feed.job.publisherImageChecks = remainingImageChecks - publisherRequestBudget.remainingImageChecks;
    feed.job.publisherCoversUpdated = metrics.updated || 0;
    feed.job.previewUpgrades = metrics.previewUpgrades || 0;
    const usage = [...publishers.values()];
    feed.job.peakPublisherLookups = Math.max(0, ...usage.map(entry => entry.lookups));
    feed.job.peakPublisherImageChecks = Math.max(0, ...usage.map(entry => entry.imageChecks));
    logStructured(dependencies.logger, {
      eventType: "PUBLISHER_IMAGE_BACKFILL_COMPLETED", trigger: "schedule", subreddit: feed.subreddit,
      candidates: metrics.candidates || 0, attempts: metrics.attempts, publisherLookups: feed.job.publisherLookups, updated: feed.job.publisherCoversUpdated,
      errors: metrics.errors + metrics.updateErrors + (metrics.queryErrors || 0),
      dependencyFailures: metrics.dependencyFailures, deferred: job.optionalImagesDeferred === true,
    });
  }
  for (const feed of feeds) await logCoverSnapshot(feed, dependencies, deadline);
};

const scheduledReadBackoff = (error, event, context, logger) => {
  const seconds = error.readBackoffSeconds;
  if (event.scheduled !== true || !Number.isInteger(seconds) || seconds < 1 || seconds > 86400) return undefined;
  logStructured(logger, { eventType: "SCRAPER_JOB_SKIPPED", reason: "reddit_read_backoff", trigger: "schedule",
    readBackoffSeconds: seconds, requestId: context.awsRequestId || "", ...(event.subreddit ? { subreddit: event.subreddit } : {}) });
  return { status: "read_backoff", readBackoffSeconds: seconds };
};

const scheduledReadBackoffStarted = (seconds, event) => {
  if (event.scheduled !== true || !Number.isInteger(seconds) || seconds < 1 || seconds > 86400) return undefined;
  return { status: "read_backoff", readBackoffSeconds: seconds };
};

const fetchAllFeeds = async (dependencies, event, context) => {
  const { env, scrapeBatchImpl, mongooseClient, newPostModel, logger } = dependencies;
  const startedAt = Date.now();
  const invocationDeadline = startedAt + (typeof context.getRemainingTimeInMillis === "function" ? context.getRemainingTimeInMillis() : 240000);
  const deadline = invocationDeadline - 5000;
  const redactionValues = [env.MONGO_CONNECTION_STRING, env.REDDIT_CLIENT_ID, env.REDDIT_SECRET_KEY, env.REDDIT_USERNAME, env.REDDIT_PASSWORD];
  const feeds = supportedSubreddits.map((subreddit) => ({ subreddit, job: { fetchedCount: 0, savedCount: 0 }, stage: "database_connect" }));
  const bySubreddit = new Map(feeds.map((feed) => [feed.subreddit, feed]));
  let result;
  let batchProblem;
  let sourceFailureFields;
  let readBackoffStartedSeconds;
  try {
    await mongooseClient.connect();
    for (const feed of feeds) feed.stage = "browser_extract";
    const timeoutMs = Math.min(160000, invocationDeadline - Date.now() - 70000);
    if (timeoutMs < 10000) throw new Error("Insufficient time for batch collection and persistence");
    const session = event.session === true || (event.session !== false && env.F5_REDDIT_SESSION_ENABLED === "true");
    result = await scrapeBatchImpl({ subreddits: [...supportedSubreddits], limit: 25, timeoutMs, logger, session,
      authenticate: event.authenticate === true, renewSession: event.renewSession === true });
    if (!result || !Array.isArray(result.feeds) || result.feeds.length > feeds.length || !Array.isArray(result.failures || [])) throw new Error("Invalid batch collection result");
    if (session && (!["reused", "renewed"].includes(result.sessionMode) || !/^[A-Za-z0-9_-]{1,128}$/.test(result.sessionGeneration || ""))) throw new Error("Batch collection did not establish its session");
    const seen = new Set();
    for (const completed of result.feeds) {
      const feed = bySubreddit.get(completed?.subreddit);
      if (!feed) throw new Error("Batch collection returned an unsupported feed");
      if (seen.has(feed.subreddit) || !validBatchChildren(completed.children, feed.subreddit)) {
        feed.children = undefined;
        feed.sourceStatus = "metadata_invalid";
        feed.terminalError = new Error("Batch feed metadata is invalid");
      } else {
        feed.children = completed.children;
        feed.job.fetchedCount = completed.children.length;
        feed.job.risingNavigations = result.risingNavigations;
      }
      seen.add(feed.subreddit);
    }
    for (const failure of result.failures || []) {
      const feed = bySubreddit.get(failure?.subreddit);
      if (!feed) throw new Error("Batch collection returned an unsupported failure");
      feed.children = undefined;
      feed.sourceStatus = "metadata_invalid";
      feed.terminalError = new Error("Batch feed metadata is invalid");
    }
    batchProblem = Boolean(result.batchFailure || result.readBackoffFailed);
    sourceFailureFields = batchFailureFields(result.batchFailure);
    for (const feed of feeds) {
      if (["reused", "renewed"].includes(result.sessionMode) && /^[A-Za-z0-9_-]{1,128}$/.test(result.sessionGeneration || "")) {
        feed.job.sessionMode = result.sessionMode;
        feed.job.sessionGeneration = result.sessionGeneration;
      }
      feed.job.sessionRenewalDeferred = result.sessionRenewalDeferred === true;
      if (feed.children && result.batchFailure?.subreddit === feed.subreddit && result.batchFailure.stage === "optional_preview") {
        feed.job.optionalImagesDeferred = true;
        feed.sourceStatus = "optional_preview_failed";
        feed.failureFields = batchFailureFields(result.batchFailure);
      }
      if (!feed.children && !feed.terminalError) {
        feed.sourceStatus = result.batchFailure?.subreddit === feed.subreddit ? "source_failed" : "not_attempted";
        feed.failureFields = batchFailureFields(result.batchFailure);
        feed.terminalError = new Error("Batch feed collection did not complete");
      }
    }
    // Persist all validated core rows before optional images can consume the reserve.
    await mapWithConcurrency(feeds.filter((feed) => feed.children && !feed.terminalError), 2, async (feed) => {
      feed.stage = "post_write";
      try {
        await insertNewPosts(feed.children, feed.subreddit, { newPostModel, logger, job: feed.job, redactionValues, coreOnly: true, deadline });
      } catch (error) { feed.terminalError = error; }
    });
    if (event.scheduled !== true) await mapWithConcurrency(feeds.filter((feed) => feed.children && !feed.terminalError), 2, async (feed) => {
      if (batchProblem) {
        feed.job.optionalImagesDeferred = true;
        feed.stage = "complete";
        return;
      }
      feed.stage = "image_backfill";
      try { await persistBatchImages(feed, { ...dependencies, redactionValues }, deadline); }
      catch { feed.job.optionalImagesDeferred = true; }
      feed.stage = "complete";
    });
    if (result.batchFailure && !result.readBackoffFailed && feeds.every((feed) => !feed.terminalError ||
      (feed.stage === "browser_extract" && ["source_failed", "not_attempted"].includes(feed.sourceStatus)))) {
      readBackoffStartedSeconds = result.readBackoffStartedSeconds;
    }
  } catch (error) {
    const skipped = scheduledReadBackoff(error, event, context, logger);
    if (skipped) {
      return skipped;
    }
    batchProblem = true;
    sourceFailureFields = batchFailureFields(error);
    if (feeds.every((feed) => feed.stage === "browser_extract" && feed.job.savedCount === 0) && !error.readBackoffFailed) {
      readBackoffStartedSeconds = error.readBackoffStartedSeconds;
    }
    for (const feed of feeds) if (!feed.terminalError) {
      feed.terminalError = error;
      feed.sourceStatus = "source_failed";
      feed.failureFields = batchFailureFields(error);
    }
  }
  const failed = feeds.filter((feed) => feed.terminalError).length;
  if (event.scheduled === true && !batchProblem && !failed) {
    try {
      await repairScheduledCovers(feeds, { ...dependencies, redactionValues }, deadline);
    } catch (error) {
      logStructured(logger, { eventType: "POST_IMAGE_BACKFILL_ERROR", stage: "scheduled_publisher_repair", ...errorFields(error, redactionValues) });
    }
  }
  const feedResults = feeds.map((feed) => finishFeed({ ...feed, startedAt, event, context, logger, redactionValues }));
  if (batchProblem || failed) {
    const paused = scheduledReadBackoffStarted(readBackoffStartedSeconds, event);
    if (paused) {
      return { ...paused, feedResults };
    }
    const cause = [sourceFailureFields.sessionReason, sourceFailureFields.httpStatus ? `HTTP ${sourceFailureFields.httpStatus}` : "",
      sourceFailureFields.retryAfterSeconds !== undefined ? `retry after ${sourceFailureFields.retryAfterSeconds}s` : ""].filter(Boolean).join(", ");
    throw new Error(`Browser batch did not complete cleanly: ${failed} feeds incomplete${cause ? `; stopped: ${cause}` : ""}`);
  }
  return { feedResults, sessionMode: result.sessionMode, sessionGeneration: result.sessionGeneration };
};

const createFetchPosts = ({
  env = process.env,
  scrapePostsImpl = scrapePosts,
  scrapeBatchImpl = scrapeBatch,
  inspectSessionImpl = inspectSession,
  imageSourceImpl = imageSource,
  fetchImageWidthImpl = fetchImageWidth,
  logger = console,
  mongooseClient = mongoose,
  newPostModel = newPost,
  now = () => new Date(),
} = {}) => {
  return async (event = {}, context = {}) => {
    if (event.redditOAuthProbe === true) {
      if (Object.keys(event).length !== 1) throw new Error("OAuth probe requires a standalone invocation");
      return probeRedditOAuth();
    }
    if (event.challengeScreenshotPublicKey !== undefined) {
      if (Object.keys(event).length !== 1) throw new Error("Screenshot capture requires a standalone invocation");
      return captureChallenge(event.challengeScreenshotPublicKey, async (screenshotPath) => {
        await mongooseClient.connect();
        const result = await scrapeBatchImpl({ limit: 1, session: true, logger, screenshotPath });
        if (result.batchFailure?.sessionReason === "feed_challenge") {
          throw Object.assign(new Error("Challenge screenshot unavailable"), { sessionReason: "feed_challenge" });
        }
      });
    }
    const hasPublisherTarget = event.publisherPostId !== undefined || event.publisherImageUrl !== undefined;
    if (hasPublisherTarget && event.publisherImageBackfill !== true) throw new Error("Targeted repair requires publisher image backfill");
    if (event.publisherImageBackfill === true) {
      if (!supportedSubreddits.includes(event.subreddit)) throw new Error("Select a configured subreddit for publisher image backfill");
      if ([event.scheduled, event.allFeeds, event.authenticate, event.renewSession, event.inspectSession].includes(true)) {
        throw new Error("Publisher image backfill requires a standalone manual invocation");
      }
      let publisherTarget;
      if (hasPublisherTarget) {
        const { publisherPostId, publisherImageUrl } = event;
        if (typeof publisherPostId !== "string" || !/^[a-z0-9]{1,20}$/.test(publisherPostId) ||
            typeof publisherImageUrl !== "string" || publisherImageUrl.length > 2048 ||
            !publisherImageUrl.startsWith("https://") || !isPublisherUrl(publisherImageUrl, { httpsOnly: true })) {
          throw new Error("Provide a Reddit post ID and a public HTTPS publisher image URL");
        }
        publisherTarget = { postId: publisherPostId, imageUrl: publisherImageUrl };
      }
      const remaining = context.getRemainingTimeInMillis?.() ?? PUBLISHER_BACKFILL_TIMEOUT_MS;
      const deadline = Date.now() + Math.min(PUBLISHER_BACKFILL_TIMEOUT_MS, remaining - 2000);
      if (deadline - Date.now() < PUBLISHER_BACKFILL_MIN_REMAINING_MS) throw new Error("Insufficient time for publisher image backfill");
      const redactionValues = [env.MONGO_CONNECTION_STRING, env.REDDIT_USERNAME, env.REDDIT_PASSWORD];
      const job = {};
      let connected = false;
      try {
        await mongooseClient.connect();
        connected = true;
      } catch (error) {
        logStructured(logger, { eventType: "POST_IMAGE_BACKFILL_ERROR", subreddit: event.subreddit, stage: "database_connect", ...errorFields(error, redactionValues) });
      }
      const metrics = connected
        ? await backfillMissingPostImages(event.subreddit, {
          newPostModel, logger, now, imageSourceImpl, fetchImageWidthImpl, redactionValues, deadline, job, publisherOnly: true, publisherTarget,
        })
        : { ...createImageResolutionMetrics(event.subreddit, "backfill"), errors: 1 };
      const result = {
        eventType: "PUBLISHER_IMAGE_BACKFILL_COMPLETED",
        subreddit: event.subreddit,
        candidates: metrics.candidates || 0,
        attempts: metrics.attempts,
        updated: metrics.updated || 0,
        errors: metrics.errors + metrics.updateErrors + (metrics.queryErrors || 0),
        dependencyFailures: metrics.dependencyFailures,
        deferred: job.optionalImagesDeferred === true,
      };
      logStructured(logger, result);
      return publisherTarget ? { ...result, publisherPostId: publisherTarget.postId } : result;
    }
    if (event.inspectSession === true) {
      await mongooseClient.connect();
      const diagnostics = await inspectSessionImpl();
      logger.log(JSON.stringify({ eventType: "BROWSER_SESSION_DIAGNOSTICS", ...diagnostics }));
      return diagnostics;
    }
    if (event.allFeeds === true) return fetchAllFeeds({ env, scrapeBatchImpl, mongooseClient, newPostModel, logger, now, imageSourceImpl, fetchImageWidthImpl }, event, context);
    const startedAt = Date.now();
    const subreddit = event.subreddit || "politics";
    const deadline = startedAt + (context.getRemainingTimeInMillis?.() ?? 240_000) - 5000;
    const job = { savedCount: 0, fetchedCount: 0 };
    const redactionValues = [env.MONGO_CONNECTION_STRING, env.REDDIT_CLIENT_ID, env.REDDIT_SECRET_KEY, env.REDDIT_USERNAME, env.REDDIT_PASSWORD];
    let stage = "database_connect";
    let terminalError;
    let skipped;
    try {
      await mongooseClient.connect();
      stage = "browser_extract";
      const remaining = typeof context.getRemainingTimeInMillis === "function" ? context.getRemainingTimeInMillis() : 120_000;
      const session = event.session === true || (event.session !== false && env.F5_REDDIT_SESSION_ENABLED === "true");
      const children = await scrapePostsImpl({ subreddit, limit: 25, timeoutMs: Math.min(session ? 210_000 : event.authenticate === true ? 150_000 : 90_000, remaining - 20_000), logger, authenticate: event.authenticate === true, session, renewSession: event.renewSession === true });
      if (children?.sessionMode) {
        job.sessionMode = children.sessionMode;
        job.sessionGeneration = children.sessionGeneration;
        job.sessionRenewalDeferred = children.sessionRenewalDeferred === true;
      }
      if (!Array.isArray(children)) throw new Error("Browser extraction response missing posts");
      job.fetchedCount = children.length;
      job.risingNavigations = children.risingNavigations;
      stage = "post_write";
      await insertNewPosts(children, subreddit, { imageSourceImpl, logger, newPostModel, job, redactionValues, coreOnly: event.scheduled === true,
        deadline: event.scheduled === true ? deadline : undefined });
      if (event.scheduled === true && event.renewSession !== true) {
        try {
          await repairScheduledCovers([{ subreddit, job }], { imageSourceImpl, fetchImageWidthImpl, logger, newPostModel, now, redactionValues }, deadline);
        } catch (error) {
          logStructured(logger, { eventType: "POST_IMAGE_BACKFILL_ERROR", subreddit, stage: "scheduled_publisher_repair", ...errorFields(error, redactionValues) });
        }
      }
      if (event.scheduled !== true) {
        stage = "image_backfill";
        job.backfillImages = await backfillMissingPostImages(subreddit, { imageSourceImpl, logger, newPostModel, now, redactionValues, job });
      }
      stage = "complete";
    } catch (error) {
      skipped = scheduledReadBackoff(error, event, context, logger);
      if (skipped) return skipped;
      const safe = errorFields(error, redactionValues);
      terminalError = Object.assign(new Error(safe.errorMessage), { name: safe.errorName, code: safe.errorCode, status: safe.status });
      if (safe.stack) terminalError.stack = safe.stack;
      const paused = stage === "browser_extract" && !error.readBackoffFailed && scheduledReadBackoffStarted(error.readBackoffStartedSeconds, event);
      if (paused) return paused;
      throw terminalError;
    } finally {
      if (!skipped) finishFeed({ job, subreddit, stage, terminalError, startedAt, event, context, logger, redactionValues });
    }
  };
};

module.exports.createFetchPosts = createFetchPosts;
module.exports.backfillMissingPostImages = backfillMissingPostImages;
module.exports.fetchPosts = createFetchPosts();
