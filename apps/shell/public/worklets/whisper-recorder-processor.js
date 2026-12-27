class WhisperRecorderProcessor extends AudioWorkletProcessor {
  process(inputs, outputs) {
    const input = inputs[0];
    const inputChannel = input?.[0];
    if (inputChannel) {
      const samples = new Float32Array(inputChannel.length);
      samples.set(inputChannel);
      this.port.postMessage(samples, [samples.buffer]);
    }

    const output = outputs[0];
    const outputChannel = output?.[0];
    if (outputChannel) {
      outputChannel.fill(0);
    }

    return true;
  }
}

registerProcessor('whisper-recorder-processor', WhisperRecorderProcessor);