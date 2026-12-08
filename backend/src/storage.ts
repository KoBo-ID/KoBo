import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

export const PRESIGN_EXPIRES_SECONDS = 120
export const PRIVATE_PREFIX = 'private/'
export const PRIVATE_GET_MIN_SECONDS = 60
export const PRIVATE_GET_MAX_SECONDS = 300
export const DEV_UPLOAD_PREFIX = '/api/dev-uploads/'
export const DEV_PRIVATE_PREFIX = '/api/dev-private/'

const PRIVATE_NOT_CONFIGURED = '[storage] private bucket is not configured (R2_PRIVATE_*).'
const FAKE_SECRET_BYTES = 32
const MS_PER_SECOND = 1000
const AVIF_BRANDS = ['avif', 'avis', 'mif1']
const HEIF_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1']

export interface PresignedPut {
  url: string
  headers: Record<string, string>
}

export interface HeadResult {
  contentType: string
  contentLength: number
}

export interface Storage {
  kind: 'r2' | 'fake'
  presignPut(key: string, contentType: string, contentLength: number): Promise<PresignedPut>
  head(key: string): Promise<HeadResult | null>
  peek(key: string, length: number): Promise<Uint8Array | null>
  delete(key: string): Promise<void>
  publicUrl(key: string): string
  presignPrivatePut(key: string, contentType: string, contentLength: number): Promise<PresignedPut>
  presignPrivateGet(key: string, expiresSeconds: number): Promise<string>
  headPrivate(key: string): Promise<HeadResult | null>
  peekPrivate(key: string, length: number): Promise<Uint8Array | null>
  deletePrivate(key: string): Promise<void>
}

export interface R2Config {
  endpoint: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  publicBaseUrl: string
  private?: { bucket: string; accessKeyId: string; secretAccessKey: string }
}

export interface FakeStorage extends Storage {
  kind: 'fake'
  put(key: string, bytes: Uint8Array, contentType: string): void
  get(key: string): { bytes: Uint8Array; contentType: string } | undefined
  has(key: string): boolean
  verifyUpload(
    key: string,
    query: { ct?: string; len?: string; exp?: string; sig?: string },
  ): boolean
  putPrivate(key: string, bytes: Uint8Array, contentType: string): void
  getPrivate(key: string): { bytes: Uint8Array; contentType: string } | undefined
  hasPrivate(key: string): boolean
  verifyPrivateUpload(
    key: string,
    query: { ct?: string; len?: string; exp?: string; sig?: string },
  ): boolean
  verifyPrivateGet(key: string, query: { exp?: string; sig?: string }): boolean
}

export function hasImageSignature(contentType: string, bytes: Uint8Array): boolean {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.slice(from, to))

  if (contentType === 'image/webp') {
    return bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP'
  }

  if (contentType === 'image/jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  }

  if (contentType === 'image/png') {
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    )
  }

  if (contentType === 'image/bmp') {
    return bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d
  }

  if (contentType === 'image/avif') {
    return bytes.length >= 12 && ascii(4, 8) === 'ftyp' && AVIF_BRANDS.includes(ascii(8, 12))
  }

  if (contentType === 'image/heic' || contentType === 'image/heif') {
    return bytes.length >= 12 && ascii(4, 8) === 'ftyp' && HEIF_BRANDS.includes(ascii(8, 12))
  }

  return false
}

function isPrivateKey(key: string): boolean {
  return key.startsWith(PRIVATE_PREFIX) && !key.includes('..')
}

export function assertPrivateKey(key: string): void {
  if (!isPrivateKey(key)) {
    throw new Error('[storage] private key must start with private/')
  }
}

function assertPublicKey(key: string): void {
  if (key.startsWith(PRIVATE_PREFIX)) {
    throw new Error('[storage] private/ objects have no public URL or public presigned PUT')
  }
}

function assertPrivateGetExpiry(expiresSeconds: number): void {
  const isWithinBounds =
    expiresSeconds >= PRIVATE_GET_MIN_SECONDS && expiresSeconds <= PRIVATE_GET_MAX_SECONDS
  if (!isWithinBounds) {
    throw new Error(
      `[storage] private GET expiry must be ${PRIVATE_GET_MIN_SECONDS}..${PRIVATE_GET_MAX_SECONDS} seconds`,
    )
  }
}

async function presignPutOn(
  client: S3Client,
  options: { bucket: string; key: string; contentType: string; contentLength: number },
): Promise<PresignedPut> {
  const command = new PutObjectCommand({
    Bucket: options.bucket,
    Key: options.key,
    ContentType: options.contentType,
    ContentLength: options.contentLength,
  })
  const url = await getSignedUrl(client, command, {
    expiresIn: PRESIGN_EXPIRES_SECONDS,
    signableHeaders: new Set(['content-type', 'content-length']),
  })
  return { url, headers: { 'Content-Type': options.contentType } }
}

async function headObjectOn(
  client: S3Client,
  bucket: string,
  key: string,
): Promise<HeadResult | null> {
  try {
    const response = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
    return {
      contentType: response.ContentType ?? '',
      contentLength: response.ContentLength ?? 0,
    }
  } catch (error) {
    const s3Error = error as { name?: string; $metadata?: { httpStatusCode?: number } }
    if (s3Error.name === 'NotFound' || s3Error.$metadata?.httpStatusCode === 404) {
      return null
    }

    throw error
  }
}

async function peekObjectOn(
  client: S3Client,
  bucket: string,
  key: string,
  length: number,
): Promise<Uint8Array | null> {
  try {
    const response = await client.send(
      new GetObjectCommand({ Bucket: bucket, Key: key, Range: `bytes=0-${length - 1}` }),
    )
    return response.Body ? await response.Body.transformToByteArray() : null
  } catch (error) {
    const s3Error = error as { name?: string; $metadata?: { httpStatusCode?: number } }
    const isNotFound =
      s3Error.name === 'NoSuchKey' ||
      s3Error.name === 'NotFound' ||
      s3Error.$metadata?.httpStatusCode === 404
    if (isNotFound) {
      return null
    }

    throw error
  }
}

export function createR2Storage(config: R2Config): Storage {
  const client = new S3Client({
    region: 'auto',
    endpoint: config.endpoint,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  })
  const privateSide = config.private
    ? {
        client: new S3Client({
          region: 'auto',
          endpoint: config.endpoint,
          credentials: {
            accessKeyId: config.private.accessKeyId,
            secretAccessKey: config.private.secretAccessKey,
          },
        }),
        bucket: config.private.bucket,
      }
    : null
  const requirePrivateBucket = () => {
    if (!privateSide) {
      throw new Error(PRIVATE_NOT_CONFIGURED)
    }

    return privateSide
  }
  const publicBaseUrl = config.publicBaseUrl.replace(/\/+$/, '')

  return {
    kind: 'r2',
    async presignPut(key, contentType, contentLength) {
      assertPublicKey(key)
      return presignPutOn(client, { bucket: config.bucket, key, contentType, contentLength })
    },
    async head(key) {
      return headObjectOn(client, config.bucket, key)
    },
    async peek(key, length) {
      return peekObjectOn(client, config.bucket, key, length)
    },
    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }))
    },
    publicUrl: (key) => {
      assertPublicKey(key)
      return `${publicBaseUrl}/${key}`
    },
    async presignPrivatePut(key, contentType, contentLength) {
      assertPrivateKey(key)
      const privateBucket = requirePrivateBucket()
      return presignPutOn(privateBucket.client, {
        bucket: privateBucket.bucket,
        key,
        contentType,
        contentLength,
      })
    },
    async presignPrivateGet(key, expiresSeconds) {
      assertPrivateKey(key)
      assertPrivateGetExpiry(expiresSeconds)
      const privateBucket = requirePrivateBucket()
      const command = new GetObjectCommand({
        Bucket: privateBucket.bucket,
        Key: key,
        ResponseCacheControl: 'no-store',
      })
      return getSignedUrl(privateBucket.client, command, { expiresIn: expiresSeconds })
    },
    async headPrivate(key) {
      assertPrivateKey(key)
      const privateBucket = requirePrivateBucket()
      return headObjectOn(privateBucket.client, privateBucket.bucket, key)
    },
    async peekPrivate(key, length) {
      assertPrivateKey(key)
      const privateBucket = requirePrivateBucket()
      return peekObjectOn(privateBucket.client, privateBucket.bucket, key, length)
    },
    async deletePrivate(key) {
      assertPrivateKey(key)
      const privateBucket = requirePrivateBucket()
      await privateBucket.client.send(
        new DeleteObjectCommand({ Bucket: privateBucket.bucket, Key: key }),
      )
    },
  }
}

export function createFakeStorage(): FakeStorage {
  const objects = new Map<string, { bytes: Uint8Array; contentType: string }>()
  const privateObjects = new Map<string, { bytes: Uint8Array; contentType: string }>()
  const secret = randomBytes(FAKE_SECRET_BYTES)
  const signUpload = (key: string, contentType: string, contentLength: string, expiresAt: string) =>
    createHmac('sha256', secret)
      .update(`${key}\n${contentType}\n${contentLength}\n${expiresAt}`)
      .digest('hex')
  const signPrivatePut = (
    key: string,
    contentType: string,
    contentLength: string,
    expiresAt: string,
  ) =>
    createHmac('sha256', secret)
      .update(`private-put\n${key}\n${contentType}\n${contentLength}\n${expiresAt}`)
      .digest('hex')
  const signPrivateGet = (key: string, expiresAt: string) =>
    createHmac('sha256', secret).update(`private-get\n${key}\n${expiresAt}`).digest('hex')
  const sameHex = (given: string, expected: string) => {
    const givenBuffer = Buffer.from(given, 'hex')
    const expectedBuffer = Buffer.from(expected, 'hex')
    return (
      givenBuffer.length === expectedBuffer.length && timingSafeEqual(givenBuffer, expectedBuffer)
    )
  }

  return {
    kind: 'fake',
    async presignPut(key, contentType, contentLength) {
      assertPublicKey(key)
      const expiresAt = String(Date.now() + PRESIGN_EXPIRES_SECONDS * MS_PER_SECOND)
      const length = String(contentLength)
      const query = new URLSearchParams({
        ct: contentType,
        len: length,
        exp: expiresAt,
        sig: signUpload(key, contentType, length, expiresAt),
      })
      return {
        url: `${DEV_UPLOAD_PREFIX}${key}?${query}`,
        headers: { 'Content-Type': contentType },
      }
    },
    async head(key) {
      const stored = objects.get(key)
      if (!stored) {
        return null
      }

      return { contentType: stored.contentType, contentLength: stored.bytes.byteLength }
    },
    async peek(key, length) {
      const stored = objects.get(key)
      return stored ? stored.bytes.slice(0, length) : null
    },
    async delete(key) {
      objects.delete(key)
    },
    verifyUpload(key, query) {
      if (!query.ct || !query.len || !query.exp || !query.sig) {
        return false
      }

      return sameHex(query.sig, signUpload(key, query.ct, query.len, query.exp))
    },
    publicUrl: (key) => {
      assertPublicKey(key)
      return `${DEV_UPLOAD_PREFIX}${key}`
    },
    async presignPrivatePut(key, contentType, contentLength) {
      assertPrivateKey(key)
      const expiresAt = String(Date.now() + PRESIGN_EXPIRES_SECONDS * MS_PER_SECOND)
      const length = String(contentLength)
      const query = new URLSearchParams({
        ct: contentType,
        len: length,
        exp: expiresAt,
        sig: signPrivatePut(key, contentType, length, expiresAt),
      })
      return {
        url: `${DEV_PRIVATE_PREFIX}${key}?${query}`,
        headers: { 'Content-Type': contentType },
      }
    },
    async presignPrivateGet(key, expiresSeconds) {
      assertPrivateKey(key)
      assertPrivateGetExpiry(expiresSeconds)
      const expiresAt = String(Date.now() + expiresSeconds * MS_PER_SECOND)
      const query = new URLSearchParams({
        exp: expiresAt,
        sig: signPrivateGet(key, expiresAt),
      })
      return `${DEV_PRIVATE_PREFIX}${key}?${query}`
    },
    async headPrivate(key) {
      assertPrivateKey(key)
      const stored = privateObjects.get(key)
      if (!stored) {
        return null
      }

      return { contentType: stored.contentType, contentLength: stored.bytes.byteLength }
    },
    async peekPrivate(key, length) {
      assertPrivateKey(key)
      const stored = privateObjects.get(key)
      return stored ? stored.bytes.slice(0, length) : null
    },
    async deletePrivate(key) {
      assertPrivateKey(key)
      privateObjects.delete(key)
    },
    verifyPrivateUpload(key, query) {
      if (!isPrivateKey(key) || !query.ct || !query.len || !query.exp || !query.sig) {
        return false
      }

      const expectedSig = signPrivatePut(key, query.ct, query.len, query.exp)
      return sameHex(query.sig, expectedSig) && Number(query.exp) > Date.now()
    },
    verifyPrivateGet(key, query) {
      if (!isPrivateKey(key) || !query.exp || !query.sig) {
        return false
      }

      return sameHex(query.sig, signPrivateGet(key, query.exp)) && Number(query.exp) > Date.now()
    },
    put: (key, bytes, contentType) => {
      assertPublicKey(key)
      objects.set(key, { bytes, contentType })
    },
    get: (key) => objects.get(key),
    has: (key) => objects.has(key),
    putPrivate: (key, bytes, contentType) => {
      assertPrivateKey(key)
      privateObjects.set(key, { bytes, contentType })
    },
    getPrivate: (key) => {
      assertPrivateKey(key)
      return privateObjects.get(key)
    },
    hasPrivate: (key) => {
      assertPrivateKey(key)
      return privateObjects.has(key)
    },
  }
}

export function storageFromEnv(env: NodeJS.ProcessEnv = process.env): Storage {
  const {
    R2_ENDPOINT,
    R2_PUBLIC_BUCKET,
    R2_PUBLIC_ACCESS_KEY_ID,
    R2_PUBLIC_SECRET_ACCESS_KEY,
    R2_PUBLIC_BASE_URL,
  } = env
  const { R2_PRIVATE_BUCKET, R2_PRIVATE_ACCESS_KEY_ID, R2_PRIVATE_SECRET_ACCESS_KEY } = env
  const hasFullPrivateConfig = Boolean(
    R2_PRIVATE_BUCKET && R2_PRIVATE_ACCESS_KEY_ID && R2_PRIVATE_SECRET_ACCESS_KEY,
  )
  const hasAnyPrivateConfig = Boolean(
    R2_PRIVATE_BUCKET || R2_PRIVATE_ACCESS_KEY_ID || R2_PRIVATE_SECRET_ACCESS_KEY,
  )
  if (hasAnyPrivateConfig && !hasFullPrivateConfig) {
    throw new Error(
      '[storage] R2_PRIVATE_* is partly set. Set all three of R2_PRIVATE_BUCKET, R2_PRIVATE_ACCESS_KEY_ID and R2_PRIVATE_SECRET_ACCESS_KEY, or none of them.',
    )
  }

  if (hasFullPrivateConfig && R2_PRIVATE_BUCKET === R2_PUBLIC_BUCKET) {
    throw new Error(
      '[storage] R2_PRIVATE_BUCKET must differ from R2_PUBLIC_BUCKET: KTM photos must never sit in the publicly readable bucket.',
    )
  }

  const hasPublicConfig = Boolean(
    R2_ENDPOINT &&
      R2_PUBLIC_BUCKET &&
      R2_PUBLIC_ACCESS_KEY_ID &&
      R2_PUBLIC_SECRET_ACCESS_KEY &&
      R2_PUBLIC_BASE_URL,
  )
  if (
    hasPublicConfig &&
    R2_ENDPOINT &&
    R2_PUBLIC_BUCKET &&
    R2_PUBLIC_ACCESS_KEY_ID &&
    R2_PUBLIC_SECRET_ACCESS_KEY &&
    R2_PUBLIC_BASE_URL
  ) {
    const publicConfig = {
      endpoint: R2_ENDPOINT,
      bucket: R2_PUBLIC_BUCKET,
      accessKeyId: R2_PUBLIC_ACCESS_KEY_ID,
      secretAccessKey: R2_PUBLIC_SECRET_ACCESS_KEY,
      publicBaseUrl: R2_PUBLIC_BASE_URL,
    }
    if (R2_PRIVATE_BUCKET && R2_PRIVATE_ACCESS_KEY_ID && R2_PRIVATE_SECRET_ACCESS_KEY) {
      return createR2Storage({
        ...publicConfig,
        private: {
          bucket: R2_PRIVATE_BUCKET,
          accessKeyId: R2_PRIVATE_ACCESS_KEY_ID,
          secretAccessKey: R2_PRIVATE_SECRET_ACCESS_KEY,
        },
      })
    }

    if (env.NODE_ENV === 'production' && env.ALLOW_FAKE_STORAGE !== '1') {
      throw new Error(
        '[storage] R2_PRIVATE_* is not fully set in production. Set every R2_PRIVATE_* variable (or ALLOW_FAKE_STORAGE=1 for e2e only).',
      )
    }

    console.log('[storage] R2_PRIVATE_* not set: private uploads (KTM photos) are disabled.')
    return createR2Storage(publicConfig)
  }

  if (env.NODE_ENV === 'production' && env.ALLOW_FAKE_STORAGE !== '1') {
    throw new Error(
      '[storage] R2_* is not fully set in production. Set every R2_PUBLIC_* variable (or ALLOW_FAKE_STORAGE=1 for e2e only).',
    )
  }

  console.log('[storage] R2_* not set: using the in-memory fake storage (uploads are lost on restart).')
  return createFakeStorage()
}
