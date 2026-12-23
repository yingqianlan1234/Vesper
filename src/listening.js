// Counts forward media progress against a monotonic clock, not the seek position.
export const MIN_REPORT_SECONDS = 30;

export function isNeteaseCatalogListen(track, source, trial = false) {
  const kind = value => typeof value === 'string' ? value.toLowerCase() : '';
  return track?.provider === 'netease' && !trial && !track.isCloud &&
    ![1, 2].includes(Number(track.t)) &&
    ![source, track.variant, track.sourceKind, track.origin].map(kind)
      .some(value => ['cloud', 'cloud-disk', 'cloud-song', 'local', 'preview', 'trial'].includes(value));
}

export class ListeningTracker {
  constructor() {
    this.session = null;
    this.nextSessionId = 0;
    this.reportingAllowed = false;
    this.diagnosticsEnabled = false;
    this.reportSink = null;
  }

  setReportSink(sink) {
    this.reportSink = sink;
  }

  setDiagnosticsEnabled(value) {
    this.diagnosticsEnabled = value === true;
    const s = this.session;
    if (s) s.diagnostic = this.diagnosticsEnabled
      ? { baseSeconds: s.seconds, mediaSeconds: 0, pauses: 0, buffering: 0, seeks: 0 } : null;
  }

  setReportingAllowed(value) {
    this.reportingAllowed = value === true;
    if (!this.reportingAllowed) this.disqualify();
  }

  disqualify() {
    if (this.session) this.session.reportEligible = false;
  }

  start({ provider, accountId, trackId, source = 'unknown', sourceId, permit = null, reportable = true }) {
    this.session = {
      sessionId: ++this.nextSessionId, provider, accountId, trackId, source, permit,
      seconds: 0, anchor: null, running: false, settled: false,
      reportEligible: this.reportingAllowed && reportable,
      diagnostic: this.diagnosticsEnabled
        ? { baseSeconds: 0, mediaSeconds: 0, pauses: 0, buffering: 0, seeks: 0 } : null,
    };
    if (this.session.reportEligible && accountId && provider === 'netease' && permit) {
      const id = Number(sourceId);
      this.reportSink?.({ accountId, permit, action: 'startplay',
        sourceId: Number.isSafeInteger(id) && id > 0 ? id : null });
    }
  }

  clear() {
    this.session = null;
  }

  resume(position, now, rate = 1) {
    const s = this.session;
    if (!s) return;
    if (!Number.isFinite(position) || !Number.isFinite(now) || !Number.isFinite(rate) || rate <= 0) {
      this.interrupt();
      return;
    }
    s.anchor = { position, now, rate };
    s.running = true;
  }

  interrupt(kind) {
    const s = this.session;
    if (!s) return;
    if (s.diagnostic) {
      if (kind === 'pause') s.diagnostic.pauses++;
      if (kind === 'buffering') s.diagnostic.buffering++;
      if (kind === 'seek') s.diagnostic.seeks++;
    }
    s.running = false;
    s.anchor = null;
  }

  progress(position, now, rate = 1) {
    const s = this.session;
    if (!s?.running) return;
    const a = s.anchor;
    if (!Number.isFinite(position) || !Number.isFinite(now) || !Number.isFinite(rate) || rate <= 0) {
      this.interrupt();
      return;
    }
    s.anchor = { position, now, rate };
    if (!a || a.rate !== rate) return;
    const wall = (now - a.now) / 1000;
    const media = position - a.position;
    if (wall <= 0 || wall > 5 || media <= 0 || media > wall * rate + 0.25) return;
    s.seconds += Math.min(wall, media / rate);
    if (s.diagnostic) s.diagnostic.mediaSeconds += media;
  }

  diagnosticSnapshot() {
    const s = this.session;
    const d = s?.diagnostic;
    if (!d) return null;
    return {
      sessionId: s.sessionId,
      mediaSeconds: d.mediaSeconds,
      validSeconds: Math.max(0, s.seconds - d.baseSeconds),
      pauses: d.pauses,
      buffering: d.buffering,
      seeks: d.seeks,
      thresholdReached: s.seconds >= MIN_REPORT_SECONDS,
    };
  }

  snapshot() {
    const s = this.session;
    return s ? {
      sessionId: s.sessionId, provider: s.provider, accountId: s.accountId,
      trackId: s.trackId, seconds: s.seconds,
    } : null;
  }

  settle(ended = false) {
    const s = this.session;
    if (!s || s.settled) return null;
    s.settled = true;
    this.interrupt();
    if (!this.reportingAllowed || !s.reportEligible || !s.accountId ||
      s.provider !== 'netease' || s.seconds < MIN_REPORT_SECONDS) return null;
    const report = this.snapshot();
    if (s.permit && this.reportSink) {
      this.reportSink({ action: 'play', accountId: s.accountId, permit: s.permit, seconds: Math.floor(s.seconds), ended });
    }
    return report;
  }
}
