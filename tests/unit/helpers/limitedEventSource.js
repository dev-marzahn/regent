export function createLimitedEventSource() {
  const streams = [];

  class LimitedEventSource extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 2;
    readyState = LimitedEventSource.CONNECTING;
    constructor(url) {
      super();
      this.url = url;
      streams.push(this);
    }
    accept() {
      this.readyState = LimitedEventSource.OPEN;
      this.onopen();
    }
    drop() {
      this.readyState = LimitedEventSource.CONNECTING;
      this.onerror();
    }
    refuse() {
      this.readyState = LimitedEventSource.CLOSED;
      this.onerror();
    }
    close() {
      this.readyState = LimitedEventSource.CLOSED;
    }
  }

  return { LimitedEventSource, streams };
}
