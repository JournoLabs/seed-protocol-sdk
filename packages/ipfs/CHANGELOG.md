# Changelog

All notable changes to this package are documented in this file.

## 0.8.7 (2026-12-30)

No user-facing changes; released at the same version as the other packages.

## 0.8.6 (2026-12-27)

#### Features

- `ipfsMirror` passes on the wrapped store's upload `sizes`, so a publish through it reports `uploadedBytes`. The IPFS copies aren't counted. `ipfsBlobStore` reports no sizes, and a publish through it has `uploadedBytes` `null`.

### Commits

#### Features

- publish: a finished publish reports the bytes it uploaded (49fe0256)

## 0.8.5 (2026-12-11)

#### Breaking

- **Breaking:** Requires Node 22.12 or later. `engines.node` is `>=22.12.0`; it was `>=20.12.0`. Node 20 reached end of life in April 2026.

## 0.8.4 (2026-12-05)

- `ipfsMirror` takes `required` (default `true`) and `onPinResult` (new types `IpfsMirrorOptions` and `PinResult`). With `required: false`, a failed pin upload or a CID not confirmed within `storedTimeoutMs` no longer fails the publish; the wrapped store's failures still do. `onPinResult({ id, cid, ok, error })` is called once per upload with the attested id and its CID: from `send` when the pin upload fails, else from `assertStored`. With `required: false`, the uploads after a failed one are still pinned; with `true`, `send` still stops at the first failure.
- `ipfsMirror` implements `BlobStore.reusable`, so a replacing publish that reuses an upload after a reload checks IPFS too. It recomputes the CID from the upload's local bytes, checks the wrapped store holds the id, then checks the pin and pins the file when it is missing, reporting that pin to `onPinResult`. A failed pin throws, or with `required: false` is reported and the id is reused. It returns false when the bytes are unavailable or changed, and the upload is prepared again (and uploaded to both stores). Before, such an id passed on the wrapped store's check alone, so a pin that never landed went unnoticed.
- `@seedprotocol/publish` is an optional peer. `src` imports only its types, so installing `@seedprotocol/ipfs` no longer pulls in publish and its dependencies; add publish yourself where you use `ipfsBlobStore`.
- `ipfsBlobStore` sets `usesUploadApi: false`, so `initPublish` no longer asks for `uploadApiBaseUrl` with it and `estimatePublishCost` reports no Arweave cost. `ipfsMirror` reports the wrapped store's value.

### Commits

#### Features

- an IPFS mirror whose pin failures don't fail the publish (d26d2891)

#### Fixes

- publish, sdk: a store without usesUploadApi still needs the upload API (3591beec)
- publish: recognise restored repeating errors in the built package (98cc540c)
- check the IPFS copy when a replacing publish reuses an upload (6830a696)
- make the @seedprotocol/publish peer optional (d36c8a86)
- publish: an IPFS-only store needs no upload API and prices no Arweave storage (bdc61c99)

## 0.8.3 (2026-11-23)

- New package. `ipfsBlobStore(options)` is a `BlobStore` for `PublishConfig.blobStore` whose ids are `ipfs://<cidv1>`, computed in `prepare` from each upload's bytes. `send` uploads each file as a CARv1 to every pinning provider; `assertStored` waits until each provider with `isPinned` reports the pin, or a gateway answers `HEAD /ipfs/<cid>`, for up to `storedTimeoutMs` (120 s).
- `ipfsMirror(store, options)` attests `store`'s ids and also pins every upload to IPFS. Each upload reaches `store` with an `IPFS-CID` tag naming its CID, and a pin that doesn't land fails the publish.
- CIDs follow Kubo's `ipfs add --cid-version=1 --raw-leaves --chunker=size-262144` with the balanced layout and 174 links per node: a file of at most 262144 bytes is one `raw` block whose CID is its SHA-256, a larger one a `dag-pb` UnixFS DAG. `computeCid`, `unixFsDag` and `toCar` are exported.
- Pinning providers: `kuboRpcPinning({ url, headers })` (Kubo RPC `dag/import` and `pin/ls`) and `pinataPinning({ jwt, groupId })` (Pinata v3 upload with `car=true`). Other services implement `PinningProvider`.
- `ipfsGatewayUrls(id, gateways)` turns an `ipfs://` id into `<gateway>/ipfs/<cid>` URLs, and `parseIpfsId(id)` returns the CID, its codec and, for a `raw` CID, the file's SHA-256.
- `ipfsBlobSource({ gateways })` reads `ipfs://` ids in the SDK (`SeedConfig.blobSources`): the key is the CID, the URLs are `<gateway>/ipfs/<cid>` in order, and `sha256` is the file's SHA-256 for a `raw` CID (none for a `dag-pb` root).
