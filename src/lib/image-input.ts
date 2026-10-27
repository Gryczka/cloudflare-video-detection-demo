export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_IMAGE_PIXELS = 1920 * 1080;
export const MAX_JSON_BYTES = 8 * 1024 * 1024;

export class ImageInputError extends Error {
	constructor(message: string, public status = 400) { super(message); }
}

/** Bound chunked bodies as well as declared lengths before byte/base64 expansion. */
export async function readImage(request: Request): Promise<ArrayBuffer> {
	const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
	if (type !== 'image/jpeg' && type !== 'image/png') throw new ImageInputError('Use a JPEG or PNG frame.', 415);
	const length = request.headers.get('content-length');
	if (length && (!/^\d+$/.test(length) || Number(length) > MAX_IMAGE_BYTES)) {
		throw new ImageInputError('Image exceeds 2 MiB.', 413);
	}
	if (!request.body) throw new ImageInputError('Image body is empty.');
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) break;
			size += value.length;
			if (size > MAX_IMAGE_BYTES) throw new ImageInputError('Image exceeds 2 MiB.', 413);
			chunks.push(value);
		}
	} catch (error) { await reader.cancel(); throw error; }
	finally { reader.releaseLock(); }
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
	const dimensions = imageDimensions(bytes, type);
	if (dimensions.width * dimensions.height > MAX_IMAGE_PIXELS) throw new ImageInputError('Frame exceeds 1920×1080 pixels.', 413);
	return bytes.buffer;
}

export async function readJson(request: Request, maxBytes = MAX_JSON_BYTES): Promise<unknown> {
	const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
	if (type !== 'application/json') throw new ImageInputError('Send an application/json request body.', 415);
	const tooLarge = `Request body exceeds ${Math.round(maxBytes / 1024 / 1024)} MiB.`;
	const length = request.headers.get('content-length');
	if (length && Number(length) > maxBytes) throw new ImageInputError(tooLarge, 413);
	if (!request.body) throw new ImageInputError('Evaluation request body is empty.');
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > maxBytes) throw new ImageInputError(tooLarge, 413);
			chunks.push(value);
		}
	} catch (error) {
		await reader.cancel();
		throw error;
	} finally {
		reader.releaseLock();
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	try {
		return JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		throw new ImageInputError('Evaluation request is not valid JSON.');
	}
}

export function decodeImageDataUrl(value: unknown): { bytes: Uint8Array; contentType: 'image/jpeg' | 'image/png'; dataUrl: string } {
	if (typeof value !== 'string') throw new ImageInputError('Each person needs an image data URL.');
	const match = value.match(/^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/]+={0,2})$/);
	if (!match) throw new ImageInputError('Use a JPEG or PNG base64 data URL.', 415);
	if (match[2].length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) throw new ImageInputError('Image exceeds 2 MiB.', 413);
	let binary = '';
	try {
		binary = atob(match[2]);
	} catch {
		throw new ImageInputError('Invalid base64 image.');
	}
	if (binary.length === 0) throw new ImageInputError('Image body is empty.');
	if (binary.length > MAX_IMAGE_BYTES) throw new ImageInputError('Image exceeds 2 MiB.', 413);
	const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
	const contentType = match[1] as 'image/jpeg' | 'image/png';
	const dimensions = imageDimensions(bytes, contentType);
	if (dimensions.width * dimensions.height > MAX_IMAGE_PIXELS) throw new ImageInputError('Frame exceeds 1920×1080 pixels.', 413);
	return { bytes, contentType, dataUrl: value };
}

export function imageDimensions(bytes: Uint8Array, type: string): { width: number; height: number } {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let width = 0, height = 0;
	if (type === 'image/png' && bytes.length >= 33 &&
		[137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => bytes[i] === b) &&
		view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452) {
		width = view.getUint32(16); height = view.getUint32(20);
		// Reject animated PNG, truncated chunks and missing IEND.
		let pos = 8, ended = false;
		while (pos + 12 <= bytes.length) {
			const length = view.getUint32(pos), tag = view.getUint32(pos + 4);
			if (tag === 0x6163544c || pos + length + 12 > bytes.length) throw new ImageInputError('Invalid or animated PNG.');
			pos += length + 12;
			if (tag === 0x49454e44) { ended = length === 0 && pos === bytes.length; break; }
		}
		if (!ended) throw new ImageInputError('Invalid PNG.');
	} else if (type === 'image/jpeg' && bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 &&
		bytes.at(-2) === 255 && bytes.at(-1) === 217) {
		let pos = 2;
		while (pos + 4 <= bytes.length) {
			if (bytes[pos++] !== 255) break;
			while (bytes[pos] === 255) pos++;
			const marker = bytes[pos++];
			if (marker === 0xda || marker === 0xd9) break;
			const length = view.getUint16(pos);
			if (length < 2 || pos + length > bytes.length) break;
			if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8) {
				height = view.getUint16(pos + 3); width = view.getUint16(pos + 5); break;
			}
			pos += length;
		}
	}
	if (!width || !height || width > 4096 || height > 4096) throw new ImageInputError('Invalid image dimensions.');
	return { width, height };
}
