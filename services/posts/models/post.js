const mongoose = require('mongoose');

const PostSchema = new mongoose.Schema({
  title: 'string',
  domain: 'string',
  commentLink: 'string',
  url: 'string',
  thumbnail: 'string',
  thumbnailCandidate: 'string',
  thumbnailMeasuredWidth: { type: Number, select: false },
  thumbnailPreviewSince: { type: Date, select: false },
  thumbnailQualityCheckedAt: { type: Date, select: false },
  created_utc: 'number',
  upvoteCount: 'number',
  commentCount: 'number',
  author: 'string',
  fetchedAt: {
    type: Date,
    default: Date.now,
    expires: 31536000
  },
  is_video: Boolean,
  media: Object,
  is_gallery: Boolean,
  gallery_data: Object,
  media_metadata: Object,
  is_self: Boolean,
  selftext: 'string',
  selftext_html: 'string',
  upvote_ratio: 'number',
  post_hint: 'string',
  rpan_video: Object,
  sub: 'string'
}, { collection: 'newposts' });

const Post = mongoose.model('newPost', PostSchema);

module.exports = Post;
