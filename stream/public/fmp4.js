/**
 * Minimal zero-dependency Annex-B H.264 -> Fragmented MP4 (fMP4) muxer for MediaSource (<video>).
 * Works over BOTH plain HTTP (LAN / Tailscale) and HTTPS in Chrome, Safari, Edge, and Firefox!
 */

function u32(v) {
  return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}

function u16(v) {
  return [(v >>> 8) & 0xff, v & 0xff];
}

function strBytes(s) {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function concat(...parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function box(type, ...payloads) {
  const body = concat(...payloads);
  const size = 8 + body.length;
  return concat(new Uint8Array(u32(size)), strBytes(type), body);
}

function fullBox(type, version, flags, ...payloads) {
  const vf = new Uint8Array([version, (flags >>> 16) & 0xff, (flags >>> 8) & 0xff, flags & 0xff]);
  return box(type, vf, ...payloads);
}

/** Splits an Annex-B byte buffer into raw NAL units (without start codes). */
export function splitAnnexBNals(data) {
  const nals = [];
  const len = data.length;
  let i = 0;
  while (i < len) {
    // Find start code 00 00 01 or 00 00 00 01
    let start = -1;
    let scLen = 0;
    while (i + 2 < len) {
      if (data[i] === 0 && data[i + 1] === 0) {
        if (data[i + 2] === 1) {
          start = i + 3;
          scLen = 3;
          break;
        }
        if (i + 3 < len && data[i + 2] === 0 && data[i + 3] === 1) {
          start = i + 4;
          scLen = 4;
          break;
        }
      }
      i++;
    }
    if (start < 0) break;
    let end = start;
    while (end + 2 < len) {
      if (data[end] === 0 && data[end + 1] === 0 && (data[end + 2] === 1 || (end + 3 < len && data[end + 2] === 0 && data[end + 3] === 1))) {
        break;
      }
      end++;
    }
    if (end + 2 >= len) end = len;
    if (end > start) nals.push(data.subarray(start, end));
    i = end;
    void scLen;
  }
  return nals;
}

export class Fmp4Muxer {
  constructor(width = 1280, height = 720, fps = 60) {
    this.width = width;
    this.height = height;
    this.fps = fps;
    this.timescale = 90000;
    this.frameDuration = Math.round(this.timescale / fps);
    this.seq = 1;
    this.dts = 0;
    this.sps = null;
    this.pps = null;
    this.initialized = false;
  }

  getCodecString() {
    if (!this.sps || this.sps.length < 4) return 'avc1.42E01F';
    const hex = (b) => b.toString(16).padStart(2, '0').toUpperCase();
    return `avc1.${hex(this.sps[1])}${hex(this.sps[2])}${hex(this.sps[3])}`;
  }

  /**
   * Feeds one Annex-B frame; returns { initSegment, mediaSegment, codec } when ready.
   */
  pushAnnexB(annexBBytes, isKeyframe) {
    const nals = splitAnnexBNals(annexBBytes);
    const vclNals = [];
    for (const nal of nals) {
      const nalType = nal[0] & 0x1f;
      if (nalType === 7) this.sps = new Uint8Array(nal);
      else if (nalType === 8) this.pps = new Uint8Array(nal);
      else if (nalType === 5 || nalType === 1 || nalType === 6) vclNals.push(nal);
    }

    if (!this.sps || !this.pps || vclNals.length === 0) return null;

    let initSegment = null;
    if (!this.initialized) {
      if (!isKeyframe) return null; // wait for first IDR keyframe
      initSegment = this.buildInitSegment();
      this.initialized = true;
    }

    // Build AVCC length-prefixed sample payload
    const sampleParts = [];
    for (const nal of vclNals) {
      sampleParts.push(new Uint8Array(u32(nal.length)), nal);
    }
    const sampleData = concat(...sampleParts);
    const mediaSegment = this.buildMediaSegment(sampleData, isKeyframe);
    return { initSegment, mediaSegment, codec: this.getCodecString() };
  }

  buildInitSegment() {
    const ftyp = box('ftyp', strBytes('isom'), new Uint8Array(u32(512)), strBytes('isomiso2avc1mp41'));

    const mvhd = fullBox(
      'mvhd', 0, 0,
      new Uint8Array(u32(0)), // creation
      new Uint8Array(u32(0)), // mod
      new Uint8Array(u32(this.timescale)),
      new Uint8Array(u32(0)), // duration
      new Uint8Array([0x00, 0x01, 0x00, 0x00]), // rate 1.0
      new Uint8Array([0x01, 0x00]), // volume 1.0
      new Uint8Array(10), // reserved
      new Uint8Array([
        0,1,0,0, 0,0,0,0, 0,0,0,0,
        0,0,0,0, 0,1,0,0, 0,0,0,0,
        0,0,0,0, 0,0,0,0, 0x40,0,0,0,
      ]),
      new Uint8Array(24), // pre_defined
      new Uint8Array(u32(2)), // next_track_ID
    );

    const tkhd = fullBox(
      'tkhd', 0, 3,
      new Uint8Array(u32(0)),
      new Uint8Array(u32(0)),
      new Uint8Array(u32(1)), // track_ID
      new Uint8Array(u32(0)),
      new Uint8Array(u32(0)),
      new Uint8Array(8),
      new Uint8Array(u16(0)),
      new Uint8Array(u16(0)),
      new Uint8Array(u16(0)),
      new Uint8Array(u16(0)),
      new Uint8Array([
        0,1,0,0, 0,0,0,0, 0,0,0,0,
        0,0,0,0, 0,1,0,0, 0,0,0,0,
        0,0,0,0, 0,0,0,0, 0x40,0,0,0,
      ]),
      new Uint8Array(u32(this.width << 16)),
      new Uint8Array(u32(this.height << 16)),
    );

    const mdhd = fullBox(
      'mdhd', 0, 0,
      new Uint8Array(u32(0)),
      new Uint8Array(u32(0)),
      new Uint8Array(u32(this.timescale)),
      new Uint8Array(u32(0)),
      new Uint8Array([0x55, 0xc4, 0x00, 0x00]),
    );

    const hdlr = fullBox(
      'hdlr', 0, 0,
      new Uint8Array(u32(0)),
      strBytes('vide'),
      new Uint8Array(12),
      strBytes('CSMC Video\0'),
    );

    const vmhd = fullBox('vmhd', 0, 1, new Uint8Array(8));
    const urlBox = fullBox('url ', 0, 1);
    const dref = fullBox('dref', 0, 0, new Uint8Array(u32(1)), urlBox);
    const dinf = box('dinf', dref);

    const avcC = box(
      'avcC',
      new Uint8Array([
        1,
        this.sps[1],
        this.sps[2],
        this.sps[3],
        0xff, // 4-byte NALU length size
        0xe1, // 1 SPS
        ...u16(this.sps.length),
      ]),
      this.sps,
      new Uint8Array([1, ...u16(this.pps.length)]),
      this.pps,
    );

    const avc1 = box(
      'avc1',
      new Uint8Array(6),
      new Uint8Array(u16(1)), // data_reference_index
      new Uint8Array(16),
      new Uint8Array(u16(this.width)),
      new Uint8Array(u16(this.height)),
      new Uint8Array([0x00, 0x48, 0x00, 0x00]), // 72 dpi
      new Uint8Array([0x00, 0x48, 0x00, 0x00]),
      new Uint8Array(4),
      new Uint8Array(u16(1)), // frame_count
      new Uint8Array(32), // compressorname
      new Uint8Array(u16(0x0018)),
      new Uint8Array([0xff, 0xff]),
      avcC,
    );

    const stsd = fullBox('stsd', 0, 0, new Uint8Array(u32(1)), avc1);
    const stts = fullBox('stts', 0, 0, new Uint8Array(u32(0)));
    const stsc = fullBox('stsc', 0, 0, new Uint8Array(u32(0)));
    const stsz = fullBox('stsz', 0, 0, new Uint8Array(u32(0)), new Uint8Array(u32(0)));
    const stco = fullBox('stco', 0, 0, new Uint8Array(u32(0)));
    const stbl = box('stbl', stsd, stts, stsc, stsz, stco);
    const minf = box('minf', vmhd, dinf, stbl);
    const mdia = box('mdia', mdhd, hdlr, minf);
    const trak = box('trak', tkhd, mdia);

    const trex = fullBox(
      'trex', 0, 0,
      new Uint8Array(u32(1)), // track_ID
      new Uint8Array(u32(1)), // default_sample_description_index
      new Uint8Array(u32(this.frameDuration)),
      new Uint8Array(u32(0)),
      new Uint8Array(u32(0)),
    );
    const mvex = box('mvex', trex);
    const moov = box('moov', mvhd, trak, mvex);

    return concat(ftyp, moov);
  }

  buildMediaSegment(sampleData, isKeyframe) {
    const mfhd = fullBox('mfhd', 0, 0, new Uint8Array(u32(this.seq++)));
    // tfhd: default-base-is-moof (0x020000)
    const tfhd = fullBox('tfhd', 0, 0x020000, new Uint8Array(u32(1)));
    const tfdt = fullBox('tfdt', 0, 0, new Uint8Array(u32(this.dts)));
    this.dts += this.frameDuration;

    // trun: data-offset-present (0x000001) | sample-duration (0x000100) | sample-size (0x000200) | sample-flags (0x000400)
    const sampleFlags = isKeyframe ? 0x02000000 : 0x01010000;
    const makeTrun = (dataOffset) =>
      fullBox(
        'trun', 0, 0x000701,
        new Uint8Array(u32(1)), // sample_count
        new Uint8Array(u32(dataOffset)),
        new Uint8Array(u32(this.frameDuration)),
        new Uint8Array(u32(sampleData.length)),
        new Uint8Array(u32(sampleFlags)),
      );

    // Measure moof size with placeholder offset 0, then fill exact offset (moofSize + 8)
    const moofProbe = box('moof', mfhd, box('traf', tfhd, tfdt, makeTrun(0)));
    const moof = box('moof', mfhd, box('traf', tfhd, tfdt, makeTrun(moofProbe.length + 8)));
    const mdat = box('mdat', sampleData);
    return concat(moof, mdat);
  }
}
