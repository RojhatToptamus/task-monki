import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  admitAttachmentFiles,
  createAttachmentClientToken,
  formatAttachmentBytes,
  modelAcceptsImageAttachments,
  prepareImageAttachment
} from './taskAttachmentDraft';

describe('task attachment draft model', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('takes any file up to the size of its kind, and none whose name promises secrets', () => {
    const files = [
      candidate('notes.md', 20),
      candidate('plan.pdf', 20),
      // Text that is too large to send is a file like any other, which the agent reads where it lies.
      candidate('large.log', 3 * 1024 * 1024),
      candidate('.env.local', 20),
      candidate('film.mov', 21 * 1024 * 1024)
    ];
    const result = admitAttachmentFiles(files, { count: 0, byteCount: 0 });

    expect(result.admitted.map(({ file, kind }) => [file.name, kind])).toEqual([['notes.md', 'text'], ['plan.pdf', 'file'], ['large.log', 'file']]);
    expect(result.rejected.map(({ file, reason }) => [file.name, reason])).toEqual([
      ['.env.local', 'This file can hold secrets, so it is not attached.'], ['film.mov', 'Files must be 20 MB or smaller.']
    ]);
  });

  it('normalizes an image and closes decoder resources', async () => {
    const close = vi.fn();
    const encode = vi.fn(async () => new Blob(['normalized'], { type: 'image/png' }));
    const preview = vi.fn(async () => new Blob(['preview'], { type: 'image/png' }));
    const file = new File([new Uint8Array([1])], 'screen.png', { type: 'image/png' });

    const prepared = await prepareImageAttachment(file, async () => ({
      width: 100,
      height: 80,
      encode,
      encodePreview: preview,
      close
    }));

    expect(prepared.file.name).toBe('screen.png');
    expect(prepared.file.type).toBe('image/png');
    expect(prepared.preview?.type).toBe('image/png');
    expect(close).toHaveBeenCalledOnce();
  });

  it('rejects unsafe decoded dimensions before encoding', async () => {
    const close = vi.fn();
    await expect(
      prepareImageAttachment(
        new File([new Uint8Array([1])], 'screen.png', { type: 'image/png' }),
        async () => ({
          width: 100_000,
          height: 100_000,
          encode: vi.fn(),
          close
        })
      )
    ).rejects.toThrow('16 megapixel');
    expect(close).toHaveBeenCalledOnce();
  });

  it('validates native decoded-frame dimensions without unsupported track dimensions', async () => {
    const frameClose = vi.fn();
    const decoderClose = vi.fn();
    class TestImageDecoder {
      readonly tracks = {
        ready: Promise.resolve(),
        selectedTrack: { frameCount: 1 }
      };

      decode() {
        return Promise.resolve({
          image: {
            displayWidth: 32,
            displayHeight: 24,
            close: frameClose
          }
        });
      }

      close = decoderClose;
    }
    class TestOffscreenCanvas {
      getContext() {
        return { drawImage: vi.fn() };
      }

      convertToBlob(input: { type: string }) {
        return Promise.resolve(new Blob(['normalized'], { type: input.type }));
      }
    }
    vi.stubGlobal('ImageDecoder', TestImageDecoder);
    vi.stubGlobal('OffscreenCanvas', TestOffscreenCanvas);

    const prepared = await prepareImageAttachment(
      new File([new Uint8Array([1])], 'screen.png', { type: 'image/png' })
    );

    expect(prepared.file.type).toBe('image/png');
    expect(frameClose).toHaveBeenCalledOnce();
    expect(decoderClose).toHaveBeenCalledOnce();
  });

  it('closes the native decoder when frame decoding fails', async () => {
    const decoderClose = vi.fn();
    class FailingImageDecoder {
      readonly tracks = {
        ready: Promise.resolve(),
        selectedTrack: { frameCount: 1 }
      };

      decode() {
        return Promise.reject(new Error('decode failed'));
      }

      close = decoderClose;
    }
    vi.stubGlobal('ImageDecoder', FailingImageDecoder);

    await expect(
      prepareImageAttachment(
        new File([new Uint8Array([1])], 'screen.png', { type: 'image/png' })
      )
    ).rejects.toThrow('could not be read');
    expect(decoderClose).toHaveBeenCalledOnce();
  });

  it('creates validated tokens and formats byte counts', () => {
    expect(createAttachmentClientToken(() => 'client-token-renderer-0001')).toBe(
      'client-token-renderer-0001'
    );
    expect(() => createAttachmentClientToken(() => '../bad')).toThrow('could not be added');
    expect(formatAttachmentBytes(512)).toBe('512 B');
    expect(formatAttachmentBytes(1024)).toBe('1 KB');
    expect(formatAttachmentBytes(2 * 1024 * 1024)).toBe('2 MB');
  });

  it('checks image capability from model input modalities', () => {
    expect(modelAcceptsImageAttachments(undefined)).toBe(false);
    expect(modelAcceptsImageAttachments(model(['text']))).toBe(false);
    expect(modelAcceptsImageAttachments(model(['text', 'image']))).toBe(true);
  });
});

function candidate(name: string, size: number) {
  return {
    name,
    size,
    type: '',
    arrayBuffer: async () => new ArrayBuffer(size)
  };
}

function model(inputModalities: string[]) {
  return {
    id: 'model',
    runtimeId: 'codex',
    modelProvider: 'openai',
    model: 'model',
    displayName: 'Model',
    hidden: false,
    isDefault: true,
    supportedReasoningEfforts: [],
    serviceTiers: [],
    inputModalities
  };
}
