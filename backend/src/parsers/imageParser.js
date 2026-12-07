import { BaseParser } from './baseParser.js';
import { recognizeImage } from '../services/ocrService.js';

export class ImageParser extends BaseParser {
  constructor() {
    super('image_ocr_parser', '1.0.0');
    this.supportedExtensions = ['.png', '.jpg', '.jpeg', '.webp'];
    this.supportedMimeTypes = ['image/png', 'image/jpeg', 'image/webp'];
  }

  async parse(buffer, context = {}) {
    const { text, confidence } = await recognizeImage(buffer);

    if (!text) {
      const err = new Error('OCR_NO_TEXT: 圖片中未辨識出任何文字');
      err.code = 'OCR_NO_TEXT';
      throw err;
    }

    return {
      parserType: this.parserType,
      parserVersion: this.parserVersion,
      fullText: text,
      sections: [
        {
          text,
          sourceLocation: { type: 'image', pageNumber: 1, ocr: true },
        },
      ],
      metadata: {
        pageCount: 1,
        ocrUsed: true,
        ocrConfidence: Math.round(confidence),
      },
    };
  }
}
