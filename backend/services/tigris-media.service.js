const {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client
} = require("@aws-sdk/client-s3")
const { FetchHttpHandler } = require("@smithy/fetch-http-handler")
const { mediaRepository } = require("../repositories/media.repository")
const {
  APPROVED_VARIANT_FORMATS,
  APPROVED_VARIANT_WIDTHS,
  CMS_UPLOAD_KEY_PREFIX,
  CMS_UPLOAD_KEY_PREFIXES,
  DERIVED_ATTACHMENT_KEY_PREFIX,
  DERIVED_INLINE_KEY_PREFIX,
  IMAGE_CONTENT_TYPE,
  LEGACY_CMS_UPLOAD_KEY_PREFIX,
  MediaRequestError,
  createLocalManifestReader,
  createTigrisMediaClient: createCoreTigrisMediaClient,
  createTigrisMediaService: createCoreTigrisMediaService,
  getLocalUploadManifestPath,
  isCmsMediaStorageKey,
  parseVariantOptions,
  validateObjectKey,
  validateRelativeMediaPath
} = require("./tigris-media.core")

function createTigrisMediaClient(env = process.env, options = {}) {
  return createCoreTigrisMediaClient(env, {
    S3Client,
    FetchHttpHandler,
    ...options
  })
}

let tigrisConnection

function getTigrisConnection() {
  if (!tigrisConnection) tigrisConnection = createTigrisMediaClient()
  return tigrisConnection
}

function createTigrisMediaService(repository = mediaRepository, options = {}) {
  const s3Options = options.s3 || {}
  return createCoreTigrisMediaService(repository, {
    ...options,
    S3Client: options.S3Client || s3Options.S3Client || S3Client,
    HeadObjectCommand: options.HeadObjectCommand || s3Options.HeadObjectCommand || HeadObjectCommand,
    GetObjectCommand: options.GetObjectCommand || s3Options.GetObjectCommand || GetObjectCommand,
    PutObjectCommand: options.PutObjectCommand || s3Options.PutObjectCommand || PutObjectCommand,
    FetchHttpHandler: options.FetchHttpHandler || s3Options.FetchHttpHandler || FetchHttpHandler,
    getDefaultConnection: getTigrisConnection
  })
}

const tigrisMediaService = createTigrisMediaService()

module.exports = {
  APPROVED_VARIANT_FORMATS,
  APPROVED_VARIANT_WIDTHS,
  CMS_UPLOAD_KEY_PREFIX,
  CMS_UPLOAD_KEY_PREFIXES,
  DERIVED_ATTACHMENT_KEY_PREFIX,
  DERIVED_INLINE_KEY_PREFIX,
  IMAGE_CONTENT_TYPE,
  LEGACY_CMS_UPLOAD_KEY_PREFIX,
  MediaRequestError,
  createTigrisMediaClient,
  createTigrisMediaService,
  createLocalManifestReader,
  getLocalUploadManifestPath,
  isCmsMediaStorageKey,
  parseVariantOptions,
  tigrisMediaService,
  validateObjectKey,
  validateRelativeMediaPath
}
