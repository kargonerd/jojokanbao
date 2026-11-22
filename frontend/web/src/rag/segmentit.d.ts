declare module "segmentit" {
  export interface SegmentWord {
    /** The word itself. */
    w: string;
    /** Part-of-speech bitmask (see segmentit docs). */
    p?: number;
  }
  export class Segment {
    constructor(options?: { punctuation?: string });
    loadDict(...dictionaries: unknown[]): void;
    doSegment(text: string, options?: { stripPunctuation?: boolean; stripStopword?: boolean }): SegmentWord[];
  }
  export function useDefault(segment: Segment): Segment;
  export function useGBK(segment: Segment): Segment;
}
