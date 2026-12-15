const {
  GetObjectCommand,
  HeadObjectCommand,
  S3Client
} = require("@aws-sdk/client-s3")
const { FetchHttpHandler } = require("@smithy/fetch-http-handler")
const { mediaRepository } = require("../repositories/media.repository")
const {
  APPROVED_VARIANT_FORMATS,
  APPROVED_VARIANT_WIDTHS,
  DERIVED_ATTACHMENT_KEY_PREFIX,
  DERIVED_INLINE_KEY_PREFIX,
  IMAGE_CONTENT_TYPE,
  MediaRequestError,
  createLocalManifestReader,
  createTigrisMediaClient: createCoreTigrisMediaClient,
  createTigrisMediaService: createCoreTigrisMediaService,
  getLocalUploadManifestPath,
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
    FetchHttpHandler: options.FetchHttpHandler || s3Options.FetchHttpHandler || FetchHttpHandler,
    getDefaultConnection: getTigrisConnection
  })
}

const tigrisMediaService = createTigrisMediaService()

module.exports = {
  APPROVED_VARIANT_FORMATS,
  APPROVED_VARIANT_WIDTHS,
  DERIVED_ATTACHMENT_KEY_PREFIX,
  DERIVED_INLINE_KEY_PREFIX,
  IMAGE_CONTENT_TYPE,
  MediaRequestError,
  createTigrisMediaClient,
  createTigrisMediaService,
  createLocalManifestReader,
  getLocalUploadManifestPath,
  parseVariantOptions,
  tigrisMediaService,
  validateObjectKey,
  validateRelativeMediaPath
}
