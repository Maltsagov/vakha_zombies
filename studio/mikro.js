// Gibt jedes Stück Ton vom Mikrofon unverändert weiter.
registerProcessor('mikro', class extends AudioWorkletProcessor {
  process([ein]) { if (ein[0]) this.port.postMessage(ein[0].slice()); return true; }
});
