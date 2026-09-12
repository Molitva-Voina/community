const {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const settings = require('../config/settings');
const { errors } = require('../errors/app-error');

let clients;

function ensureConfigured() {
  const required = [
    settings.storage.internalEndpoint,
    settings.storage.publicEndpoint,
    settings.storage.bucket,
    settings.storage.accessKeyId,
    settings.storage.secretAccessKey,
  ];
  if (required.some((value) => !value)) {
    throw errors.unavailable('DEPENDENCY_UNAVAILABLE', 'Community S3 не настроен');
  }
}

function clientOptions(endpoint) {
  return {
    endpoint,
    region: settings.storage.region,
    forcePathStyle: settings.storage.forcePathStyle,
    // A presigned PUT must not contain a checksum calculated for the empty
    // request body. The browser uploads the body later and Community verifies
    // the declared SHA-256 itself during confirm.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    credentials: {
      accessKeyId: settings.storage.accessKeyId,
      secretAccessKey: settings.storage.secretAccessKey,
    },
  };
}

function getClients() {
  ensureConfigured();
  const signature = JSON.stringify([
    settings.storage.internalEndpoint,
    settings.storage.publicEndpoint,
    settings.storage.region,
    settings.storage.accessKeyId,
    settings.storage.secretAccessKey,
    settings.storage.forcePathStyle,
  ]);
  if (!clients || clients.signature !== signature) {
    clients = {
      signature,
      internal: new S3Client(clientOptions(settings.storage.internalEndpoint)),
      public: new S3Client(clientOptions(settings.storage.publicEndpoint)),
    };
  }
  return clients;
}

function timeoutSignal() {
  return AbortSignal.timeout(settings.storage.requestTimeoutMs);
}

async function send(command) {
  return getClients().internal.send(command, { abortSignal: timeoutSignal() });
}

async function ensureBucket() {
  try {
    await send(new HeadBucketCommand({ Bucket: settings.storage.bucket }));
  } catch (error) {
    const missing =
      error?.$metadata?.httpStatusCode === 404 || error?.name === 'NotFound' || error?.name === 'NoSuchBucket';
    if (!missing) throw error;
    await send(new CreateBucketCommand({ Bucket: settings.storage.bucket }));
  }
}

async function createUploadUrl({ objectKey, mimeType, checksumSha256, category }) {
  const command = new PutObjectCommand({
    Bucket: settings.storage.bucket,
    Key: objectKey,
    ContentType: mimeType,
    Metadata: {
      category,
      ...(checksumSha256 ? { sha256: checksumSha256 } : {}),
    },
  });
  const uploadUrl = await getSignedUrl(getClients().public, command, {
    expiresIn: settings.storage.uploadTtlSeconds,
  });
  return {
    uploadUrl,
    method: 'PUT',
    expiresIn: settings.storage.uploadTtlSeconds,
    headers: {
      'content-type': mimeType,
    },
  };
}

async function inspectObject(objectKey) {
  const value = await send(new HeadObjectCommand({ Bucket: settings.storage.bucket, Key: objectKey }));
  return {
    sizeBytes: Number(value.ContentLength),
    mimeType: String(value.ContentType ?? '')
      .split(';')[0]
      .trim()
      .toLowerCase(),
    metadata: value.Metadata ?? {},
  };
}

async function readObject(objectKey, maxBytes) {
  const value = await send(new GetObjectCommand({ Bucket: settings.storage.bucket, Key: objectKey }));
  const chunks = [];
  let total = 0;
  for await (const chunk of value.Body) {
    total += chunk.length;
    if (total > maxBytes) {
      value.Body.destroy?.();
      throw errors.unprocessable('FILE_TOO_LARGE', 'Фактический размер файла превышает разрешённый');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

async function putObject(objectKey, body, mimeType, metadata = {}) {
  await send(
    new PutObjectCommand({
      Bucket: settings.storage.bucket,
      Key: objectKey,
      Body: body,
      ContentLength: body.length,
      ContentType: mimeType,
      Metadata: metadata,
    }),
  );
}

async function deleteObject(objectKey) {
  await send(new DeleteObjectCommand({ Bucket: settings.storage.bucket, Key: objectKey }));
}

async function createDownloadUrl(objectKey, options = {}) {
  const command = new GetObjectCommand({
    Bucket: settings.storage.bucket,
    Key: objectKey,
    ...(options.fileName
      ? { ResponseContentDisposition: `attachment; filename*=UTF-8''${encodeURIComponent(options.fileName)}` }
      : {}),
  });
  return getSignedUrl(getClients().public, command, { expiresIn: settings.storage.downloadTtlSeconds });
}

async function health() {
  try {
    ensureConfigured();
    await send(new HeadBucketCommand({ Bucket: settings.storage.bucket }));
    return { configured: true, available: true, bucket: settings.storage.bucket };
  } catch {
    return {
      configured: Boolean(settings.storage.internalEndpoint && settings.storage.publicEndpoint),
      available: false,
      bucket: settings.storage.bucket,
    };
  }
}

function resetClientsForTest() {
  clients = undefined;
}

module.exports = {
  ensureBucket,
  createUploadUrl,
  inspectObject,
  readObject,
  putObject,
  deleteObject,
  createDownloadUrl,
  health,
  resetClientsForTest,
};
