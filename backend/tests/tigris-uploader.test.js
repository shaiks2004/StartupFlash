const fs = require("node:fs/promises")
const os = require("node:os")
const path = require("node:path")
const { Readable } = require("node:stream")
const test = require("node:test")
const assert = require("node:assert/strict")
const {
  mediaUploadRecords,
  readTigrisConfig,
  uploadOne,
  verifyBucketReadAccess,
  verifyBucketWriteAccess
} = require("../../migration/scripts/tigris-uploader")

function mockNotFound() {
  return Object.assign(new Error("not found"), {
    name: "NotFound",
    $metadata: { httpStatusCode: 404 }
  })
}

test("requires the exact Tigris target without exposing configured values", () => {
  const config = readTigrisConfig({
    TIGRIS_BUCKET_NAME: "startupflash-media",
    TIGRIS_ACCESS_KEY_ID: "test-access",
    TIGRIS_SECRET_ACCESS_KEY: "test-secret",
    TIGRIS_ENDPOINT: "https://t3.storage.dev",
    TIGRIS_REGION: "auto"
  })
  assert.equal(config.bucket, "startupflash-media")
  assert.throws(() => readTigrisConfig({
    TIGRIS_BUCKET_NAME: "wrong-bucket",
    TIGRIS_ACCESS_KEY_ID: "test-access",
    TIGRIS_SECRET_ACCESS_KEY: "test-secret",
    TIGRIS_ENDPOINT: "https://t3.storage.dev",
    TIGRIS_REGION: "auto"
  }), /does not match the approved/)
})

test("only selects attachment records and loose inline images for upload", () => {
  const records = mediaUploadRecords({
    media: {
      media: [
        {
          file_exists: true,
          legacy_wp_attachment_id: 17,
          original_relative_path: "2025/01/image.png",
          file_size_bytes: 12,
          sha256: "a".repeat(64),
          mime_type: "image/png"
        },
        { file_exists: false, legacy_wp_attachment_id: 18 }
      ],
      looseInlineFiles: [{
        file_exists: true,
        original_relative_path: "2025/01/loose.jpg",
        file_size_bytes: 34,
        sha256: "b".repeat(64)
      }]
    }
  })

  assert.deepEqual(records.map((record) => record.key), [
    "wordpress/uploads/2025/01/image.png",
    "wordpress/inline/2025/01/loose.jpg"
  ])
  assert.equal(records[0].content_type, "image/png")
  assert.equal(records[1].content_type, "image/jpeg")
})

test("tests read permissions and writes, verifies, and deletes only a unique test key", async () => {
  let body
  let present = false
  let putInput
  let deletedKey
  const client = {
    async send(command) {
      if (command.constructor.name === "HeadBucketCommand"
        || command.constructor.name === "ListObjectsV2Command") return {}
      if (command.constructor.name === "PutObjectCommand") {
        putInput = command.input
        body = command.input.Body
        present = true
        return {}
      }
      if (command.constructor.name === "HeadObjectCommand") {
        if (!present) throw mockNotFound()
        return { ContentLength: body.length, ContentType: "image/png" }
      }
      if (command.constructor.name === "GetObjectCommand") {
        return { Body: Readable.from([body]) }
      }
      if (command.constructor.name === "DeleteObjectCommand") {
        deletedKey = command.input.Key
        present = false
        return {}
      }
      throw new Error("Unexpected S3 command")
    }
  }

  await verifyBucketReadAccess(client, "startupflash-media")
  await verifyBucketWriteAccess(client, "startupflash-media")

  assert.equal(putInput.Bucket, "startupflash-media")
  assert.equal(putInput.IfNoneMatch, "*")
  assert.match(putInput.Key, /^__startupflash_preflight__\//)
  assert.equal(deletedKey, putInput.Key)
  assert.equal(present, false)
})

test("uploads absent media conditionally and verifies uploaded bytes", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "startupflash-tigris-"))
  const source = path.join(directory, "image.png")
  const body = Buffer.from("verified image body")
  await fs.writeFile(source, body)
  const sha256 = require("node:crypto").createHash("sha256").update(body).digest("hex")
  let present = false
  let putInput
  const client = {
    async send(command) {
      if (command.constructor.name === "HeadObjectCommand") {
        if (!present) throw mockNotFound()
        return { ContentLength: body.length, ContentType: "image/png" }
      }
      if (command.constructor.name === "PutObjectCommand") {
        putInput = command.input
        present = true
        return {}
      }
      if (command.constructor.name === "GetObjectCommand") {
        return { Body: Readable.from([body]) }
      }
      throw new Error("Unexpected S3 command")
    }
  }

  try {
    const result = await uploadOne(client, "startupflash-media", directory, {
      source_type: "attachment",
      attachment_id: 2,
      relative_path: "image.png",
      byte_length: body.length,
      sha256,
      content_type: "image/png",
      key: "wordpress/uploads/image.png"
    })
    assert.equal(result.status, "uploaded_verified")
    assert.equal(putInput.IfNoneMatch, "*")
    assert.equal(present, true)
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
})
