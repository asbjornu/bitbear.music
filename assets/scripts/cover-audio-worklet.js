// AudioWorklet processor for cover-audio.js. cover-audio.js prepends the
// libopenmpt loader prelude and the generated libopenmpt.js, then loads the
// combined source with AudioWorklet.addModule(). Rendering the module on the
// audio thread keeps playback steady even while the main thread is busy
// painting the tracker view.
//
// AudioWorkletGlobalScope has no DOM or network APIs, so the wasm binary and
// module bytes arrive through the port from the main thread. Keep this file
// to standard JavaScript and AudioWorklet globals only.

var workletRuntimePromise = null;

function ensureWorkletRuntime(wasmBytes) {
    if (!workletRuntimePromise) {
        workletRuntimePromise = WebAssembly.instantiate(
            new Uint8Array(wasmBytes),
            workletWasmImports.imports
        ).then(function (result) {
            workletWasmImports.callback(result.instance, result.module);

            return workletRuntimeReady;
        }).then(function () {
            if (workletRuntimeError) {
                throw new Error(workletRuntimeError);
            }

            return libopenmpt;
        }).catch(function (error) {
            // A rejected promise must not poison Retry: a failed first
            // instantiation should be attempted again on the next load.
            workletRuntimePromise = null;
            throw error;
        });
    }

    return workletRuntimePromise;
}

class CoverAudioProcessor extends AudioWorkletProcessor {
    constructor() {
        super();

        this.module = 0;
        this.left = 0;
        this.right = 0;
        this.channels = 0;
        this.token = 0;
        this.seekId = 0;
        this.generation = 0;
        this.playing = false;
        this.framesSinceSnapshot = 0;
        this.queue = Promise.resolve();

        this.port.onmessage = (event) => {
            var data = event.data || {};

            this.queue = this.queue.then(() => this.handle(data)).catch((error) => {
                this.port.postMessage({
                    type: 'error',
                    token: data.token || 0,
                    error: String((error && error.message) || error)
                });
            });
        };
    }

    destroyModule() {
        if (this.module) {
            libopenmpt._openmpt_module_destroy(this.module);
        }

        if (this.left) {
            libopenmpt._free(this.left);
        }

        if (this.right) {
            libopenmpt._free(this.right);
        }

        this.module = 0;
        this.left = 0;
        this.right = 0;
        this.channels = 0;
        this.playing = false;
        this.framesSinceSnapshot = 0;
    }

    lastState() {
        var module = this.module;
        var vu = [];
        var index;
        var left;
        var right;

        for (index = 0; index < this.channels; index += 1) {
            left = libopenmpt._openmpt_module_get_current_channel_vu_left(module, index);
            right = libopenmpt._openmpt_module_get_current_channel_vu_right(module, index);
            vu.push(Math.min(1, Math.max(0, left, right)));
        }

        return {
            order: libopenmpt._openmpt_module_get_current_order(module),
            pattern: libopenmpt._openmpt_module_get_current_pattern(module),
            row: libopenmpt._openmpt_module_get_current_row(module),
            position: libopenmpt._openmpt_module_get_position_seconds(module),
            bpm: libopenmpt._openmpt_module_get_current_estimated_bpm(module),
            vu: vu
        };
    }

    sendState() {
        var state;

        if (!this.module) {
            return;
        }

        state = this.lastState();
        state.type = 'state';
        state.token = this.token;
        state.seekId = this.seekId;
        state.generation = this.generation;
        this.framesSinceSnapshot = 0;
        this.port.postMessage(state);
    }

    handle(data) {
        if (data.type === 'unload') {
            this.destroyModule();
            this.token = 0;
            this.generation = 0;

            return;
        }

        if (data.type === 'load') {
            return ensureWorkletRuntime(data.wasm).then(() => {
                var bytes = new Uint8Array(data.module);
                var pointer;
                var module;

                this.destroyModule();
                pointer = libopenmpt._malloc(bytes.length);
                libopenmpt.HEAPU8.set(bytes, pointer);
                module = libopenmpt._openmpt_module_create_from_memory(
                    pointer,
                    bytes.length,
                    0,
                    0,
                    0
                );
                libopenmpt._free(pointer);

                if (!module) {
                    throw new Error('libopenmpt could not read the module');
                }

                this.module = module;
                this.channels = libopenmpt._openmpt_module_get_num_channels(module);
                this.left = libopenmpt._malloc(128 * 4);
                this.right = libopenmpt._malloc(128 * 4);
                this.token = data.token;
                this.seekId = 0;
                this.generation = 0;
                this.playing = false;
                this.framesSinceSnapshot = 0;
                this.port.postMessage({ type: 'loaded', token: this.token });
                this.sendState();
            });
        }

        if (!this.module || data.token !== this.token) {
            return;
        }

        if (data.type === 'play') {
            this.generation = data.generation || 0;
            this.playing = true;
            this.sendState();
        } else if (data.type === 'pause') {
            this.generation = data.generation || 0;
            this.playing = false;
            this.sendState();
        } else if (data.type === 'seek') {
            this.generation = data.generation || 0;
            this.seekId = data.seekId || 0;
            // Apply the main thread's transport state so a seek committed
            // after EOF (but before its ended reply arrives) resumes playback,
            // while seeks made while paused stay paused.
            this.playing = Boolean(data.playing);
            libopenmpt._openmpt_module_set_position_seconds(
                this.module,
                Number(data.seconds) || 0
            );
            this.sendState();
        }
    }

    process(inputs, outputs) {
        var output = outputs[0] || [];
        var left = output[0];
        var right = output[1];
        var frames;
        var heap;
        var leftOffset;
        var rightOffset;

        if (!this.playing || !this.module || !left) {
            if (left) {
                left.fill(0);
            }

            if (right) {
                right.fill(0);
            }

            return true;
        }

        frames = libopenmpt._openmpt_module_read_float_stereo(
            this.module,
            sampleRate,
            left.length,
            this.left,
            this.right
        );
        heap = libopenmpt.HEAPF32;
        leftOffset = this.left >> 2;
        rightOffset = this.right >> 2;

        if (frames > 0) {
            left.set(heap.subarray(leftOffset, leftOffset + frames));

            if (right) {
                right.set(heap.subarray(rightOffset, rightOffset + frames));
            }
        }

        if (frames < left.length) {
            left.fill(0, frames);

            if (right) {
                right.fill(0, frames);
            }

            // The module reached its end. Rewind so pressing play again starts
            // from the top, and let the main thread reset the transport UI.
            this.playing = false;
            libopenmpt._openmpt_module_set_position_seconds(this.module, 0);
            this.sendState();
            this.port.postMessage({
                type: 'ended',
                token: this.token,
                generation: this.generation
            });

            return true;
        }

        this.framesSinceSnapshot += left.length;

        if (this.framesSinceSnapshot >= sampleRate / 30) {
            this.sendState();
        }

        return true;
    }
}

registerProcessor('cover-audio', CoverAudioProcessor);
