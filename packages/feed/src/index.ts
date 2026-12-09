import { fetchFeedItemsBySchemaName, getFeedItemsBySchemaNameForMonth } from './getFeedItems';

export {
  fetchFeedItemsBySchemaName,
  getFeedItemsBySchemaName,
  getFeedItemsBySchemaNameForMonth,
} from './getFeedItems';
export {
  loadFeedConfig,
  DEFAULT_SITE_CONFIG,
  getSiteConfig,
  setSiteConfig,
  resetSiteConfig,
  resolveSiteConfig,
  type SiteConfigOverrides,
} from './config';
export { parseRssString, type ParsedRssChannel } from './consume/parseRss';
export {
  htmlToMarkdown,
  itemMarkdown,
  llmsTxt,
  llmsTxtItemLinks,
  type ItemLicense,
  type ItemMarkdownOptions,
  type LlmsTxtInput,
  type LlmsTxtLink,
  type LlmsTxtSection,
} from './agentReadable';
export type { FeedConfig, FeedFormat, FeedItem } from './types';
export {
  initializeFeedPlatform,
  teardownFeedPlatform,
  DEFAULT_ARWEAVE_HOST,
} from './bootstrap';
export {
  classifyMediaRef,
  normalizeFeedItemFields,
  getFeedItemStringField,
  isEasAttestationExplorerUrl,
  resolveSeedRssImageRelationRef,
  resolveSeedRssImageRelationFromItem,
  SEED_RSS_IMAGE_RELATION_FIELD_KEYS,
} from '@seedprotocol/arweave';
export type {
  FeedFieldManifest,
  FeedFieldDescriptor,
  FeedFieldRole,
  ClassifyMediaRefOptions,
  MediaRefClassification,
  ResolveMediaRefReason,
  ResolveMediaRefResult,
  ResolveMediaRefOptions,
  NormalizedMediaField,
  NormalizedHtmlField,
  NormalizedTextField,
  NormalizedFeedFieldValue,
  SeedRssImageRelationRef,
} from '@seedprotocol/arweave';
import pluralize from 'pluralize';
import type { FeedFormat, FeedItem, TransformOptions, FeedConfig, ImageMetadata } from './types';

export type { TransformOptions } from './types';
import { generateAtomFeed, generateJsonFeed, type AtomFeed, type JsonFeed } from 'feedsmith';
import { generateRssXml } from './rss/generateRssXml';
import { CacheManager } from './cache/CacheManager';
import { loadCacheConfig } from './cache/config';
import { loadFeedConfig, resolveSiteConfig, type SiteConfigOverrides } from './config';
import { checkIfNoneMatch, generateETag } from './utils/etag';
import { buildContentKey, type CachedFeedContent, type CacheContentKeyOptions } from './cache/types';
import { ArweaveImageService } from './services/arweaveImageService';
import { feedDebug } from './debug';
import { getQueryCacheManager, isArweaveTransactionGatewayUrl } from '@seedprotocol/query';
import { resolveSeedRssImageRelationRef } from '@seedprotocol/arweave';
import {
  pickFeedItemContent,
  pickFeedItemDescription,
  filterItemsByRichTextDataUriImagePolicy,
} from './pickFeedItemRichText';

export {
  pickFeedItemContent,
  pickFeedItemDescription,
  feedItemRichTextContainsDataUriImage,
  filterItemsByRichTextDataUriImagePolicy,
} from './pickFeedItemRichText';

/** RSS enclosure URL from a plain string (URL or tx id) or nested Image relation object. */
function getEnclosureUrlFromImageRelationField(value: unknown): string | undefined {
  return resolveSeedRssImageRelationRef(value, { ipfsGateway: loadFeedConfig().ipfsGateway })?.mediaUrl
}

interface RssImageCandidate {
  url: string
  mimeType?: string
  width?: number
  height?: number
  size?: number
  format?: string
}

function coercePositiveNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return undefined
}

function extractRssImageCandidateFromRelationFieldValue(
  value: unknown
): RssImageCandidate | undefined {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const candidate = extractRssImageCandidateFromRelationFieldValue(entry)
      if (candidate) return candidate
    }
    return undefined
  }

  const url = getEnclosureUrlFromImageRelationField(value)
  if (!url) return undefined

  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>
    const mimeType =
      (typeof record.mimeType === 'string' && record.mimeType) ||
      (typeof record.type === 'string' && record.type) ||
      (typeof record.contentType === 'string' && record.contentType) ||
      undefined
    return {
      url,
      mimeType,
      width: coercePositiveNumber(record.width),
      height: coercePositiveNumber(record.height),
      size: coercePositiveNumber(record.size ?? record.fileSize),
      format: typeof record.format === 'string' ? record.format : undefined,
    }
  }

  return { url }
}

function extractRssImageCandidate(item: Record<string, unknown>): RssImageCandidate | undefined {
  if (item._hasImage && item._imageMetadata && typeof item._imageMetadata === 'object') {
    const imageMeta = item._imageMetadata as ImageMetadata
    if (imageMeta.url) {
      return {
        url: imageMeta.url,
        mimeType: imageMeta.mimeType,
        width: imageMeta.width,
        height: imageMeta.height,
        size: imageMeta.size,
        format: imageMeta.format,
      }
    }
  }

  const imageCandidateFields = [
    'feature_image',
    'featureImage',
    'image',
    'images',
    'cover_image',
    'coverImage',
    'thumbnail',
    'thumbnail_image',
    'thumbnailImage',
  ]

  for (const key of imageCandidateFields) {
    if (!(key in item)) continue
    const candidate = extractRssImageCandidateFromRelationFieldValue(item[key])
    if (candidate) return candidate
  }

  return undefined
}

function applyRssImageCandidate(
  rssItem: Record<string, unknown>,
  item: Record<string, unknown>,
  imageCandidate: RssImageCandidate,
  schemaName: string,
  siteAuthor: FeedConfig['author'],
  siteCopyright: FeedConfig['copyright'],
): void {
  const mediaType = imageCandidate.mimeType || 'image/jpeg'

  rssItem.enclosures = [
    {
      url: imageCandidate.url,
      type: mediaType,
      ...(imageCandidate.size ? { length: imageCandidate.size } : {}),
    },
  ]

  const mediaContent: Record<string, unknown> = {
    url: imageCandidate.url,
    type: mediaType,
    medium: 'image',
  }

  if (imageCandidate.width) mediaContent.width = imageCandidate.width
  if (imageCandidate.height) mediaContent.height = imageCandidate.height
  if (imageCandidate.size) mediaContent.fileSize = imageCandidate.size
  if (imageCandidate.format) mediaContent.format = imageCandidate.format
  rssItem['media:content'] = [mediaContent]

  const thumbnail: Record<string, unknown> = { url: imageCandidate.url }
  if (imageCandidate.width) thumbnail.width = imageCandidate.width
  if (imageCandidate.height) thumbnail.height = imageCandidate.height
  rssItem['media:thumbnail'] = [thumbnail]

  if (item.title) {
    rssItem['media:title'] = item.title
  }

  const mediaDescription = item.description || item.summary || item.title || ''
  if (mediaDescription) {
    rssItem['media:description'] = mediaDescription
  }

  if (item.title) {
    const keywords: string[] = []
    keywords.push(...String(item.title).toLowerCase().split(/\s+/).filter((w) => w.length > 3))
    if (item.description) {
      keywords.push(...String(item.description).toLowerCase().split(/\s+/).filter((w) => w.length > 3))
    }
    if (keywords.length > 0) {
      rssItem['media:keywords'] = [...new Set(keywords)].slice(0, 10).join(', ')
    }
  }

  if (Array.isArray(item.authors) && item.authors.length > 0) {
    rssItem['media:credit'] = item.authors.map((author: { name?: string; displayName?: string }) => ({
      value: author.name || author.displayName || 'Unknown',
      role: 'author',
    }))
  } else if (siteAuthor) {
    rssItem['media:credit'] = [{ value: siteAuthor.name, role: 'author' }]
  }

  if (siteCopyright) {
    rssItem['media:copyright'] = siteCopyright
  }

  if (schemaName) {
    rssItem['media:category'] = [
      {
        value: schemaName,
        scheme: 'http://www.schema.org/',
      },
    ]
  }

  rssItem['media:group'] = [
    {
      'media:content': [mediaContent],
      'media:thumbnail': [thumbnail],
      'media:title': item.title || 'Untitled',
      'media:description': mediaDescription,
    },
  ]

  if (
    imageCandidate.url &&
    typeof item.content === 'string' &&
    item.content.trim() !== '' &&
    !item.content.includes(imageCandidate.url)
  ) {
    const imageHtml = `<img src="${imageCandidate.url}" alt="${item.title || ''}"${imageCandidate.width ? ` width="${imageCandidate.width}"` : ''}${imageCandidate.height ? ` height="${imageCandidate.height}"` : ''} />`
    rssItem['content:encoded'] = `${imageHtml}\n${item.content}`
  }
}

// Initialize cache manager
let cacheManager: CacheManager | null = null;

function getCacheManager(): CacheManager {
  if (!cacheManager) {
    const config = loadCacheConfig();
    cacheManager = new CacheManager(config);
  }
  return cacheManager;
}

/**
 * Reset cache manager (useful for testing)
 */
export function resetCacheManager(): void {
  cacheManager = null;
}

// ============================================================================
// Feed Transformation
// ============================================================================

/** Image probes in flight at once while enriching a page of items. */
const ENRICH_CONCURRENCY = 8

async function runWithConcurrency(tasks: Array<() => Promise<void>>, limit: number): Promise<void> {
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < tasks.length) {
      const task = tasks[next++]!
      await task()
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker))
}

/** Cached metadata for an Arweave transaction, probing it on a miss. */
async function imageMetadataFor(
  transactionId: string,
  imageService: ArweaveImageService,
  cache: CacheManager,
): Promise<ImageMetadata | null> {
  const cached = await cache.getImageMetadata(transactionId)
  if (cached) return cached
  feedDebug('detecting image for transaction %s', transactionId)
  const metadata = await imageService.detectImage(transactionId)
  // No gateway answered: leave it uncached so the next request tries again. Otherwise cached even
  // when it isn't an image, to avoid probing again.
  if (metadata) await cache.setImageMetadata(transactionId, metadata)
  return metadata
}

/** The transaction id in an Arweave gateway URL (`https://<gateway>/<txId>`), else undefined. */
function arweaveTransactionIdOf(url: string): string | undefined {
  if (!isArweaveTransactionGatewayUrl(url)) return undefined
  return new URL(url).pathname.replace(/^\//, '')
}

/**
 * The Arweave transaction whose metadata fills in an item's image enclosure: an `image` item's
 * own storage transaction; for other schemas, the image `extractRssImageCandidate` picks (a
 * feature or cover image), when it is an Arweave transaction URL and lacks its size or type.
 */
function enclosureTransactionOf(item: FeedItem, schemaName: string): string | undefined {
  const record = item as Record<string, unknown>
  if (schemaName === 'image') {
    return (record.storageTransactionId || record.storage_transaction_id) as string | undefined
  }
  const candidate = extractRssImageCandidate(record)
  if (!candidate || (candidate.width && candidate.height && candidate.mimeType)) return undefined
  return arweaveTransactionIdOf(candidate.url)
}

/** Adds `_imageMetadata` / `_hasImage` to an item whose enclosure transaction is an image. */
async function enrichFeedItemWithMedia(
  item: FeedItem,
  schemaName: string,
  imageService: ArweaveImageService,
  cache: CacheManager,
): Promise<void> {
  const record = item as Record<string, unknown>
  const transactionId = enclosureTransactionOf(item, schemaName)
  if (!transactionId) return
  try {
    const metadata = await imageMetadataFor(transactionId, imageService, cache)
    if (!metadata?.isImage) return
    // For a related image, keep the URL the item already links to.
    const candidate = schemaName === 'image' ? undefined : extractRssImageCandidate(record)
    record._imageMetadata = candidate ? { ...metadata, url: candidate.url } : metadata
    record._hasImage = true
  } catch (error) {
    console.warn(`Error enriching item with transaction ${transactionId}:`, error)
  }
}

/** Enriches items in place with image metadata (see enclosureTransactionOf). */
async function enrichFeedItemsWithMedia(
  items: FeedItem[],
  schemaName: string,
  imageService: ArweaveImageService,
  cache: CacheManager,
): Promise<FeedItem[]> {
  const toEnrich = items.filter((item) => enclosureTransactionOf(item, schemaName))
  feedDebug('enriching %d items with image metadata', toEnrich.length)
  await runWithConcurrency(
    toEnrich.map((item) => () => enrichFeedItemWithMedia(item, schemaName, imageService, cache)),
    ENRICH_CONCURRENCY,
  )
  return items
}

/** Items with image metadata added when image metadata is enabled (main and archive feeds). */
async function withImageMetadata(
  items: FeedItem[],
  schemaName: string,
  cache: CacheManager,
): Promise<FeedItem[]> {
  const imageMetadata = cache.getConfig().imageMetadata
  if (!imageMetadata?.enabled) return items
  const imageService = new ArweaveImageService({
    gateways: imageMetadata.gateways,
    timeout: imageMetadata.timeout,
  })
  return enrichFeedItemsWithMedia(items, schemaName, imageService, cache)
}

/** A feed item's own properties plus the standard feed fields transformToFeedItems maps them to. */
type TransformedFeedItem = Record<string, unknown> & {
  id: unknown
  title: unknown
  link: unknown
  description: string
  content: string
  pubDate: Date
  date: Date
  guid: unknown
  _imageMetadata?: ImageMetadata
  _hasImage?: boolean
}

/**
 * Transforms GraphQL items into feed items.
 * This function preserves all dynamic properties from the items.
 */
function transformToFeedItems(
  items: FeedItem[],
  options: TransformOptions
): TransformedFeedItem[] {
  const { itemUrlBase, itemUrlPath, richTextDataUriImages = 'omit_items' } = options

  const filtered = filterItemsByRichTextDataUriImagePolicy(
    items as Record<string, unknown>[],
    richTextDataUriImages,
  ) as FeedItem[]

  return filtered.map((item) => {
    // Determine item ID - try multiple possible fields
    const itemId = item.id || item.seedUid || item.SeedUid || item.storageTransactionId || item.storage_transaction_id

    // Determine item URL - prefer link/Link, then import_url/importUrl, fallback to constructed URL
    const fallbackUrl = `${itemUrlBase.replace(/\/$/, '')}/${itemUrlPath.replace(/^\//, '')}/${itemId}`
    const itemUrl = item.link || item.Link || item.import_url || item.importUrl || fallbackUrl
    
    // Determine publication date - try multiple sources
    let date: Date
    if (item.pubDate || item.PubDate) {
      // pubDate might be a string like "Mon, 07 Apr 2025 00:03:29 GMT"
      const pubDateStr = item.pubDate || item.PubDate
      date = new Date(pubDateStr as string)
    } else if (item.timeCreated) {
      // timeCreated is a Unix timestamp
      date = new Date(Number(item.timeCreated) * 1000)
    } else if (item.publishedAt || item.createdAt || item.updatedAt) {
      const dateValue: unknown = item.publishedAt || item.createdAt || item.updatedAt
      date = dateValue && typeof dateValue === 'object' && dateValue.constructor === Date
        ? dateValue as Date
        : new Date(dateValue as string | number)
    } else {
      date = new Date()
    }

    const description = pickFeedItemDescription(item)
    const content = pickFeedItemContent(item)

    // Start with all properties from the item to preserve dynamic schema
    const feedItem: TransformedFeedItem = {
      ...item, // Preserve all dynamic properties first
      // Map to standard feed fields
      id: itemId,
      title: item.title || item.Title || 'Untitled',
      link: itemUrl,
      description,
      content,
      pubDate: date,
      date: date,
      // Map guid - use full URL when available for proper permalink
      guid: item.guid || item.Guid || item.link || item.Link || itemUrl,
    }

    if (typeof feedItem.html === 'string' && feedItem.Html === undefined) {
      feedItem.Html = feedItem.html
    }
    if (typeof feedItem.Html === 'string' && feedItem.html === undefined) {
      feedItem.html = feedItem.Html
    }
    if (typeof feedItem.body === 'string' && feedItem.Body === undefined) {
      feedItem.Body = feedItem.body
    }
    if (typeof feedItem.Body === 'string' && feedItem.body === undefined) {
      feedItem.body = feedItem.Body
    }

    // Add image metadata if available from enrichment
    if (item._imageMetadata && item._hasImage) {
      const imageMeta = item._imageMetadata as ImageMetadata
      feedItem._imageMetadata = imageMeta
      feedItem._hasImage = true
    }

    // Convert any date-like string properties to Date objects
    Object.keys(feedItem).forEach((key) => {
      const value = feedItem[key]
      if (typeof value === 'string' && /date|time|published|created|updated/i.test(key) && key !== 'pubDate' && key !== 'date') {
        const dateValue = new Date(value)
        if (!isNaN(dateValue.getTime())) {
          feedItem[key] = dateValue
        }
      }
    })

    return feedItem
  })
}

// ============================================================================
// Feed Generator
// ============================================================================

export interface FeedPaginationOptions {
  page: number
  pageSize: number
  hasNext: boolean
  baseUrl: string
}

export interface FeedArchiveLink {
  rel: string
  href: string
}

/** A Date for Atom's `<updated>` from a Date or a date string; undefined for anything else. */
function atomDate(value: unknown): Date | undefined {
  const date = value instanceof Date ? value : typeof value === 'string' && value.trim() ? new Date(value) : undefined
  return date && Number.isFinite(date.getTime()) ? date : undefined
}

/** An Atom text construct from a string; feedsmith drops a bare string. A construct passes through. */
function atomText(value: unknown, type?: 'html'): { value: string; type?: string } | undefined {
  if (typeof value === 'string') return value ? { value, ...(type && { type }) } : undefined
  if (value && typeof value === 'object' && typeof (value as { value?: unknown }).value === 'string') {
    return value as { value: string; type?: string }
  }
  return undefined
}

export const createFeed = (
  items: FeedItem[],
  schemaName: string,
  format: FeedFormat,
  cacheBust?: string,
  pagination?: FeedPaginationOptions,
  archiveLinks?: FeedArchiveLink[],
  isArchive?: boolean,
  transformOverrides?: Partial<TransformOptions>,
  siteConfigOverrides?: SiteConfigOverrides,
): Promise<string> => {
  const siteConfig = resolveSiteConfig(siteConfigOverrides)
  const collectionName = pluralize(schemaName)
  // Feed document self-links use feedUrl; channel home/link uses siteUrl
  const feedUrlBase = `${siteConfig.feedUrl}/${collectionName}/${format}`
  const feedUrl = cacheBust ? `${feedUrlBase}?v=${cacheBust}` : feedUrlBase
  const feedTitle = `${siteConfig.title} - ${capitalize(collectionName)}`
  const now = new Date()

  const feedConfig = loadFeedConfig()

  // Build RFC 5005 links from pagination or archiveLinks
  const links: Array<{ rel: string; href: string; type?: string }> = []
  if (pagination) {
    const base = pagination.baseUrl.replace(/\?.*$/, '')
    const sep = base.includes('?') ? '&' : '?'
    if (pagination.hasNext) {
      links.push({ rel: 'next', href: `${base}${sep}page=${pagination.page + 1}` })
    }
    if (pagination.page > 1) {
      links.push({ rel: 'previous', href: `${base}${sep}page=${pagination.page - 1}` })
      links.push({ rel: 'first', href: `${base}${sep}page=1` })
    }
  }
  if (archiveLinks?.length) {
    for (const al of archiveLinks) {
      links.push({ rel: al.rel, href: al.href })
    }
  }

  // Transform items to preserve all dynamic properties
  const transformedItems = transformToFeedItems(items, {
    schemaName,
    itemUrlBase: feedConfig.itemUrlBase,
    itemUrlPath: feedConfig.itemUrlPath,
    richTextDataUriImages:
      transformOverrides?.richTextDataUriImages ?? feedConfig.richTextDataUriImages,
  })

  // Generate feed based on format using FeedSmith
  switch (format) {
    case 'atom': {
      // Atom feed requires: id, title, updated, links, entries
      const atomLinks: Array<{ href: string; rel?: string; type?: string }> = [
        { href: feedUrl, rel: 'self' },
        { href: siteConfig.siteUrl },
      ]
      for (const link of links) {
        atomLinks.push({
          href: link.href,
          rel: link.rel,
          type: link.type,
        })
      }
      const atomFeed = {
        id: feedUrl,
        title: { value: feedTitle },
        updated: now,
        links: atomLinks,
        subtitle: atomText(siteConfig.description),
        rights: atomText(siteConfig.copyright),
        authors: siteConfig.author ? [{
          name: siteConfig.author.name,
          email: siteConfig.author.email,
          uri: siteConfig.author.link,
        }] : undefined,
        entries: transformedItems.map((item) => {
          // Atom entries require: id, title, updated, links
          const entry: Record<string, unknown> = {
            ...item, // Preserve all dynamic properties, the item's own title, updated and links included
            // RFC 4287 requires a valid <updated>: an empty, unparseable or numeric value falls back
            // to the item's published time, then now
            updated: atomDate(item.updated) ?? atomDate(item.date) ?? atomDate(item.pubDate) ?? now,
            links: item.links ?? (item.link ? [{ href: item.link }] : []),
            // The same identifier as RSS's guid (D26)
            id: item.guid || item.id || item.link,
            title: atomText(item.title),
            rights: atomText(item.rights),
            // Item content is HTML, as in RSS's content:encoded and JSON Feed's content_html
            content: atomText(item.content, 'html'),
            summary: atomText(item.summary),
          }
          if (item.description) entry.summary = atomText(item.description)
          
          // Add image as enclosure link if available
          if (item._imageMetadata && item._hasImage) {
            const imageMeta = item._imageMetadata
            if (!entry.links) entry.links = []
            ;(entry.links as unknown[]).push({
              href: imageMeta.url,
              rel: 'enclosure',
              type: imageMeta.mimeType || 'image/jpeg',
              length: imageMeta.size,
            })
            
            // Enhance content with image if not already present
            const entryContent = entry.content as { value: string; type?: string } | undefined
            if (imageMeta.url && entryContent && !entryContent.value.includes(imageMeta.url)) {
              const imageHtml = `<img src="${imageMeta.url}" alt="${item.title || ''}"${imageMeta.width ? ` width="${imageMeta.width}"` : ''}${imageMeta.height ? ` height="${imageMeta.height}"` : ''} />`
              entry.content = { ...entryContent, value: `${imageHtml}\n${entryContent.value}` }
            }
          }
          
          // Dynamic properties pass through unchecked; id, title and updated are always set
          return entry as unknown as AtomFeed.Entry<Date>
        }),
      }
      return Promise.resolve(generateAtomFeed(atomFeed) as string)
    }
    case 'json': {
      // JSON feed requires: title, items (with id)
      const nextUrl = pagination?.hasNext
        ? `${pagination.baseUrl.replace(/\?.*$/, '')}?page=${pagination.page + 1}`
        : undefined
      const jsonFeed = {
        title: feedTitle,
        home_page_url: siteConfig.siteUrl,
        feed_url: feedUrl,
        ...(nextUrl && { next_url: nextUrl }),
        description: siteConfig.description,
        author: siteConfig.author ? {
          name: siteConfig.author.name,
          url: siteConfig.author.link,
        } : undefined,
        items: transformedItems.map((item) => {
          // JSON items require: id
          const jsonItem: Record<string, unknown> = {
            ...item, // Preserve all dynamic properties
            // The same identifier as RSS's guid (D26)
            id: item.guid || item.id || item.link,
          }
          if (item.title) jsonItem.title = item.title
          if (item.link) jsonItem.url = item.link
          if (item.content) jsonItem.content_html = item.content
          if (item.description) jsonItem.summary = item.description
          if (item.date || item.pubDate) jsonItem.date_published = item.date || item.pubDate
          
          // Add image and attachments if available
          if (item._imageMetadata && item._hasImage) {
            const imageMeta = item._imageMetadata
            jsonItem.image = imageMeta.url
            
            // Add as attachment
            if (!jsonItem.attachments) jsonItem.attachments = []
            ;(jsonItem.attachments as unknown[]).push({
              url: imageMeta.url,
              mime_type: imageMeta.mimeType || 'image/jpeg',
              size_in_bytes: imageMeta.size,
              title: item.title || 'Image',
            })
            
            // Enhance content_html with image if not already present
            const contentHtml = jsonItem.content_html as string | undefined
            if (imageMeta.url && contentHtml && !contentHtml.includes(imageMeta.url)) {
              const imageHtml = `<img src="${imageMeta.url}" alt="${item.title || ''}"${imageMeta.width ? ` width="${imageMeta.width}"` : ''}${imageMeta.height ? ` height="${imageMeta.height}"` : ''} />`
              jsonItem.content_html = `${imageHtml}\n${contentHtml}`
            }
          }
          
          // Dynamic properties pass through unchecked; id is always set
          return jsonItem as unknown as JsonFeed.Item<Date>
        }),
      }
      const jsonResult = generateJsonFeed(jsonFeed)
      return Promise.resolve(typeof jsonResult === 'string' ? jsonResult : JSON.stringify(jsonResult))
    }
    case 'rss':
    default: {
      // RSS feed requires: title, link, description, items
      const rssFeed = {
        title: feedTitle,
        link: siteConfig.siteUrl,
        description: siteConfig.description,
        links: links.length ? links.map((l) => ({ rel: l.rel, href: l.href, type: l.type })) : undefined,
        isArchive: isArchive ?? false,
        language: siteConfig.language,
        copyright: siteConfig.copyright,
        webMaster: siteConfig.author?.email,
        pubDate: now,
        lastBuildDate: now,
        items: transformedItems.map((item) => {
          // RSS items can have dynamic properties
          const rssItem: Record<string, unknown> = {
            ...item, // Preserve all dynamic properties
          }
          
          // Ensure required/standard RSS fields
          if (item.title) rssItem.title = item.title
          if (item.link) rssItem.link = item.link
          if (item.description) rssItem.description = item.description
          if (item.date || item.pubDate) rssItem.pubDate = item.date || item.pubDate
          
          // Map guid - RSS requires guid for proper item identification
          if (item.guid) {
            rssItem.guid = {
              value: item.guid,
              isPermaLink: typeof item.guid === 'string' && (item.guid.startsWith('http://') || item.guid.startsWith('https://'))
            }
          } else if (item.id) {
            rssItem.guid = {
              value: item.id,
              isPermaLink: typeof item.id === 'string' && (item.id.startsWith('http://') || item.id.startsWith('https://'))
            }
          }
          
          const imageCandidate = extractRssImageCandidate(item)
          if (imageCandidate) {
            applyRssImageCandidate(
              rssItem,
              item,
              imageCandidate,
              schemaName,
              siteConfig.author,
              siteConfig.copyright
            )
          }

          if (
            typeof item.content === 'string' &&
            item.content.trim() !== '' &&
            rssItem['content:encoded'] === undefined
          ) {
            rssItem['content:encoded'] = item.content
          }
          
          // Use Dublin Core namespace for additional metadata
          const dc: { date?: unknown; dates?: Date[]; identifier?: unknown[]; source?: unknown } = {}
          rssItem.dc = dc
          
          // Add date using dc namespace (supports multiple dates)
          if (item.date || item.pubDate) {
            dc.date = item.date || item.pubDate
          }
          if (item.timeCreated) {
            // Convert Unix timestamp to Date for dc namespace
            const timeCreatedDate = new Date(Number(item.timeCreated) * 1000)
            if (!dc.dates) dc.dates = []
            dc.dates.push(timeCreatedDate)
          }
          
          // Add identifier using dc namespace
          if (item.seedUid || item.SeedUid) {
            if (!dc.identifier) dc.identifier = []
            dc.identifier.push(item.seedUid || item.SeedUid)
          }
          if (item.storageTransactionId || item.storage_transaction_id) {
            if (!dc.identifier) dc.identifier = []
            dc.identifier.push(item.storageTransactionId || item.storage_transaction_id)
          }
          
          // Add source/relation for import_url
          if (item.import_url || item.importUrl) {
            dc.source = item.import_url || item.importUrl
          }
          
          // Include raw custom fields as well (FeedSmith may preserve them)
          if (item.seedUid || item.SeedUid) rssItem.seedUid = item.seedUid || item.SeedUid
          if (item.storageTransactionId || item.storage_transaction_id) {
            rssItem.storageTransactionId = item.storageTransactionId || item.storage_transaction_id
          }
          if (item.timeCreated) rssItem.timeCreated = item.timeCreated
          
          return rssItem
        }),
      }
      return Promise.resolve(generateRssXml(rssFeed))
    }
  }
}

// ============================================================================
// Route Handler
// ============================================================================

function getContentType(format: FeedFormat): string {
  switch (format) {
    case 'atom':
      return 'application/atom+xml; charset=utf-8'
    case 'json':
      return 'application/feed+json; charset=utf-8'
    case 'rss':
    default:
      return 'application/rss+xml; charset=utf-8'
  }
}

function parseFormat(segment: string): FeedFormat | null {
  const normalized = segment.toLowerCase()
  if (['rss', 'atom', 'json'].includes(normalized)) {
    return normalized as FeedFormat
  }
  return null
}

function capitalize(str: string): string {
  return str.charAt(0).toUpperCase() + str.slice(1)
}

/** Hash of what a feed body is built from besides its items' content (see CachedFeedContent). */
/** The site config a body was built for; sites sharing a cache directory differ here. */
function siteFingerprint(siteConfig: FeedConfig): string {
  return generateETag(JSON.stringify(siteConfig))
}

function feedFingerprint(inputs: {
  sourceEtag?: string
  siteConfig: FeedConfig
  cacheBust?: string
}): string {
  return generateETag(
    JSON.stringify([inputs.sourceEtag ?? null, inputs.siteConfig, inputs.cacheBust ?? null]),
  )
}

type FeedRequest = {
  schemaName: string
  format: FeedFormat
  contentKeyOptions?: CacheContentKeyOptions
  ifNoneMatch?: string | null
  siteConfig: FeedConfig
  cacheBust?: string
  /** Cache-Control max-age / s-maxage in seconds. */
  maxAge: number
  /**
   * Ask query before serving a cached body (page 1): the body is rebuilt when query's collection
   * ETag changed. Otherwise (later pages, archives) a cached body is served until its TTL ends.
   */
  revalidate: boolean
  /** Items, with query's collection ETag when the collection cache answered. */
  fetchItems: () => Promise<{ items: FeedItem[]; sourceEtag?: string }>
  render: (items: FeedItem[]) => Promise<string>
}

function feedResponse(
  request: FeedRequest,
  body: { content: string | null; contentType?: string; etag: string; lastModified: number },
  status: number,
  extraHeaders: Record<string, string> = {},
): Response {
  const headers: Record<string, string> = {
    ETag: body.etag,
    'Last-Modified': new Date(body.lastModified * 1000).toUTCString(),
    'Cache-Control': `public, max-age=${request.maxAge}, s-maxage=${request.maxAge}, must-revalidate`,
    ...extraHeaders,
  }
  if (status !== 304) {
    headers['Content-Type'] = body.contentType ?? getContentType(request.format)
    headers['X-Feed-Schema'] = request.schemaName
    headers['X-Feed-Format'] = request.format
  }
  return new Response(status === 304 ? null : body.content, { status, headers })
}

/** A cached body, or 304 when the client already has it. */
function cachedFeedResponse(
  request: FeedRequest,
  cached: CachedFeedContent,
  xCache: string,
  extraHeaders?: Record<string, string>,
): Response {
  if (request.ifNoneMatch && checkIfNoneMatch(request.ifNoneMatch, cached.etag)) {
    feedDebug('%s for %s:%s, 304', xCache, request.schemaName, request.format)
    return feedResponse(request, { ...cached, content: null }, 304)
  }
  feedDebug('%s for %s:%s', xCache, request.schemaName, request.format)
  return feedResponse(request, cached, 200, { 'X-Cache': xCache, ...extraHeaders })
}

/**
 * The feed body for a request: from the content cache while it was built from the same inputs,
 * else built from fresh items and cached. The ETag is derived from query's collection ETag when
 * known (so it survives rebuilds of an unchanged feed), else from the body.
 */
async function serveFeed(request: FeedRequest): Promise<Response> {
  const { schemaName, format, contentKeyOptions } = request
  const cache = getCacheManager()
  const cacheEnabled = cache.getConfig().enabled

  try {
    let fetched: { items: FeedItem[]; sourceEtag?: string } | undefined
    if (request.revalidate) fetched = await request.fetchItems()
    const fingerprint = feedFingerprint({
      sourceEtag: fetched?.sourceEtag,
      siteConfig: request.siteConfig,
      cacheBust: request.cacheBust,
    })

    if (cacheEnabled) {
      const cached = await cache.getFeedContent(schemaName, format, contentKeyOptions, { fingerprint })
      if (cached) return cachedFeedResponse(request, cached, 'HIT')
    }

    fetched ??= await request.fetchItems()
    feedDebug('building %s:%s from %d items', schemaName, format, fetched.items.length)
    const content = await request.render(fetched.items)
    const contentType = getContentType(format)
    const etag = fetched.sourceEtag
      ? generateETag(`${fingerprint}:${buildContentKey(schemaName, format, contentKeyOptions)}`)
      : generateETag(content)
    const stored = cacheEnabled
      ? await cache.setFeedContent(
          schemaName,
          format,
          {
            content,
            contentType,
            etag,
            fingerprint,
            siteFingerprint: siteFingerprint(request.siteConfig),
          },
          contentKeyOptions,
        )
      : null
    if (stored) return cachedFeedResponse(request, stored, 'MISS')
    return feedResponse(
      request,
      { content, contentType, etag, lastModified: Math.floor(Date.now() / 1000) },
      200,
    )
  } catch (error) {
    console.error(`Feed generation error for ${schemaName}:${format}:`, error)
    if (cacheEnabled) {
      const stale = await cache.getFeedContent(schemaName, format, contentKeyOptions, {
        siteFingerprint: siteFingerprint(request.siteConfig),
      })
      if (stale) {
        return cachedFeedResponse(request, stale, 'STALE', { Warning: '110 - "Response is stale"' })
      }
    }
    return new Response(
      JSON.stringify({
        error: 'Failed to generate feed',
        message: error instanceof Error ? error.message : 'Unknown error',
      }),
      { status: 500, headers: { 'Content-Type': 'application/json' } },
    )
  }
}

function invalidFormatResponse(formatSegment: string): Response {
  return new Response(JSON.stringify({ error: `Invalid feed format: ${formatSegment}` }), {
    status: 400,
    headers: { 'Content-Type': 'application/json' },
  })
}

/**
 * Main route handler for feed generation.
 *
 * URL Pattern: /:collection/:format
 * Examples:
 *   - /posts/rss    → RSS feed of posts
 *   - /posts/atom   → Atom feed of posts
 *   - /identities/json → JSON feed of identities
 *   - /posts/rss?v=1234567890 → RSS feed with cache busting parameter
 *
 * Page 1 asks `@seedprotocol/query` on every request (one round when its collection is cached,
 * none within `CACHE_MAX_AGE`) and rebuilds only when the collection changed; its Cache-Control
 * max-age is `CACHE_MAX_AGE`. Later pages are cached for `CACHE_PAGE_TTL`.
 */
export async function handleFeedRequest(
  collectionSegment: string,
  formatSegment: string,
  ifNoneMatch?: string | null,
  cacheBust?: string,
  page?: number,
  siteConfigOverrides?: SiteConfigOverrides,
): Promise<Response> {
  const format = parseFormat(formatSegment)
  if (!format) return invalidFormatResponse(formatSegment)

  // De-pluralize the collection name to get model type
  const schemaName = pluralize.singular(collectionSegment.toLowerCase())
  const collectionName = pluralize(schemaName)
  const siteConfig = resolveSiteConfig(siteConfigOverrides)

  const pageNum = Math.max(1, page ?? 1)
  const pageSize = loadFeedConfig().pageSize
  const cache = getCacheManager()
  let hasNext = false

  return serveFeed({
    schemaName,
    format,
    contentKeyOptions: pageNum > 1 ? { page: pageNum } : undefined,
    ifNoneMatch,
    siteConfig,
    cacheBust,
    maxAge: pageNum === 1 ? (getQueryCacheManager().getConfig().maxAge ?? 0) : 3600,
    revalidate: pageNum === 1,
    fetchItems: async () => {
      // One item past the page tells whether there is a next page.
      const { items, etag } = await fetchFeedItemsBySchemaName(schemaName, {
        limit: pageSize + 1,
        skip: (pageNum - 1) * pageSize,
      })
      hasNext = items.length > pageSize
      return { items: items.slice(0, pageSize) as FeedItem[], sourceEtag: etag }
    },
    render: async (items) => {
      const archiveLinks: FeedArchiveLink[] = []
      if (pageNum === 1) {
        // Archive months are UTC, like queryBySchemaForMonth's bounds.
        const now = new Date()
        const prevMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
        archiveLinks.push({
          rel: 'prev-archive',
          href: `${siteConfig.feedUrl}/${collectionName}/archive/${prevMonth.getUTCFullYear()}/${prevMonth.getUTCMonth() + 1}/${format}`,
        })
      }
      return createFeed(
        await withImageMetadata(items, schemaName, cache),
        schemaName,
        format,
        cacheBust,
        { page: pageNum, pageSize, hasNext, baseUrl: `${siteConfig.feedUrl}/${collectionName}/${format}` },
        archiveLinks.length ? archiveLinks : undefined,
        false,
        undefined,
        siteConfigOverrides,
      )
    },
  })
}

/**
 * Route handler for monthly archive feeds (RFC 5005).
 *
 * URL Pattern: /:collection/archive/:year/:month/:format
 * Examples:
 *   - /posts/archive/2024/02/rss → RSS feed of posts from February 2024 (UTC)
 */
export async function handleArchiveFeedRequest(
  collectionSegment: string,
  year: number,
  month: number,
  formatSegment: string,
  ifNoneMatch?: string | null,
  cacheBust?: string,
  siteConfigOverrides?: SiteConfigOverrides,
): Promise<Response> {
  if (!Number.isInteger(year) || year < 1970 || year > 2100) {
    return new Response(
      JSON.stringify({ error: `Invalid year: ${year}` }),
      { status: 400, headers: { 'Content-Type': 'application/json' } }
    );
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    return new Response(
      JSON.stringify({ error: `Invalid month: ${month}` }),
      { status: 400, headers: { 'Content-Type': 'application/json' } }
    );
  }

  const format = parseFormat(formatSegment)
  if (!format) return invalidFormatResponse(formatSegment)

  const schemaName = pluralize.singular(collectionSegment.toLowerCase())
  const collectionName = pluralize(schemaName)
  const siteConfig = resolveSiteConfig(siteConfigOverrides)
  const cache = getCacheManager()

  return serveFeed({
    schemaName,
    format,
    contentKeyOptions: { archive: { year, month } },
    ifNoneMatch,
    siteConfig,
    cacheBust,
    maxAge: 86400,
    revalidate: false,
    fetchItems: async () => ({
      items: (await getFeedItemsBySchemaNameForMonth(schemaName, year, month)) as FeedItem[],
    }),
    render: async (items) => {
      const baseUrl = `${siteConfig.feedUrl}/${collectionName}/${format}`
      const archiveBase = `${siteConfig.feedUrl}/${collectionName}/archive`
      const archiveLinks: FeedArchiveLink[] = [
        { rel: 'prev-archive', href: `${archiveBase}/${month === 1 ? year - 1 : year}/${month === 1 ? 12 : month - 1}/${format}` },
        { rel: 'current', href: baseUrl },
      ]
      const nextYear = month === 12 ? year + 1 : year
      const nextMonth = month === 12 ? 1 : month + 1
      const now = new Date()
      if (nextYear < now.getUTCFullYear() || (nextYear === now.getUTCFullYear() && nextMonth <= now.getUTCMonth() + 1)) {
        archiveLinks.push({ rel: 'next-archive', href: `${archiveBase}/${nextYear}/${nextMonth}/${format}` })
      }
      return createFeed(
        await withImageMetadata(items, schemaName, cache),
        schemaName,
        format,
        cacheBust,
        undefined,
        archiveLinks,
        true,
        undefined,
        siteConfigOverrides,
      )
    },
  })
}
