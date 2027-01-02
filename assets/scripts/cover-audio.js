(function (window, document) {
    'use strict';

    // Plays a tracker module over the cover art in the #cover-art dialog,
    // using libopenmpt (the engine behind Demozoo's Cowbell player). The
    // artwork carries a ProTracker-style view: one colour-coded column per
    // channel, a static window of pattern rows that follows playback, the
    // sample/instrument currently loaded on each channel, and a meter per
    // channel along the bottom. Nothing loads until the visitor presses play.

    var script = document.currentScript;
    var base = script && script.src ? script.src.replace(/[^/]*$/, '') : '/assets/scripts/';

    // One colour per channel, cycling for modules with more channels than this.
    var PALETTE = [
        '#a78bfa', '#38bdf8', '#f472b6', '#fbbf24', '#34d399', '#fb7185',
        '#c084fc', '#4ade80', '#fdba74', '#93c5fd', '#f9a8d4', '#a3e635'
    ];

    function rgb(hex) {
        var value = parseInt(hex.slice(1), 16);

        return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
    }

    // Lighter text colour, so channel text keeps contrast over its own bar.
    function tint(hex, ratio) {
        var parts = rgb(hex);
        var r = Math.round(parts[0] + (255 - parts[0]) * ratio);
        var g = Math.round(parts[1] + (255 - parts[1]) * ratio);
        var b = Math.round(parts[2] + (255 - parts[2]) * ratio);

        return 'rgb(' + r + ', ' + g + ', ' + b + ')';
    }

    function rgba(hex, alpha) {
        var parts = rgb(hex);

        return 'rgba(' + parts[0] + ', ' + parts[1] + ', ' + parts[2] + ', ' + alpha + ')';
    }

    var context = null;
    var libPromise = null;
    var libScript = null;
    var runtimeReady = false;
    var engine = null;
    var enginePromise = null;
    var session = null;
    var pendingFocusSession = null;
    var pendingFocusOrigin = null;
    var focusListener = null;
    var utf8 = new TextDecoder('utf-8');
    var latin1 = new TextDecoder('windows-1252');

    // AudioWorkletGlobalScope has no performance, crypto or network APIs, and
    // libopenmpt.js expects a few of them during startup. The loader prelude
    // runs before the generated libopenmpt.js and processor source in the same
    // worklet module; wasm and module bytes are supplied through the port.
    var WORKLET_PRELUDE = [
        'var performance = { now: function () { return (typeof currentTime === "number" ? currentTime : Date.now() / 1000) * 1000; } };',
        'var crypto = { getRandomValues: function (view) { var bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength); for (var i = 0; i < bytes.length; i += 1) { bytes[i] = Math.floor(Math.random() * 256); } return view; } };',
        'var workletWasmImports = null;',
        'var workletRuntimeResolve;',
        'var workletRuntimeReady = new Promise(function (resolve) { workletRuntimeResolve = resolve; });',
        'var workletRuntimeError = null;',
        'var libopenmpt = {',
        '    instantiateWasm: function (imports, callback) { workletWasmImports = { imports: imports, callback: callback }; return {}; },',
        '    onRuntimeInitialized: function () { workletRuntimeResolve(true); },',
        '    onAbort: function (reason) { workletRuntimeError = "libopenmpt aborted" + (reason ? ": " + reason : ""); workletRuntimeResolve(true); },',
        '    print: function () {},',
        '    printErr: function () {}',
        '};'
    ].join('\n');

    function readString(lib, pointer) {
        var heap = lib.HEAPU8;
        var end = pointer;
        var bytes;
        var text;

        if (!pointer) {
            return '';
        }

        while (heap[end] !== 0) {
            end += 1;
        }

        bytes = heap.subarray(pointer, end);
        text = utf8.decode(bytes);

        // Old modules label samples in Latin-1, not UTF-8.
        return text.indexOf('\uFFFD') === -1 ? text : latin1.decode(bytes);
    }

    function audioContext() {
        var AudioContext = window.AudioContext || window.webkitAudioContext;

        if (!context) {
            context = new AudioContext();
        }

        if (context.state === 'suspended') {
            context.resume();
        }

        return context;
    }

    function loadLib() {
        if (!libPromise) {
            libPromise = initializeLib();
        }

        // A timeout only gives up waiting for this attempt. The injected
        // script is left alone, so Retry reuses the pending runtime instead of
        // evaluating the vendored script again and colliding with its globals.
        return waitForLib(libPromise);
    }

    function initializeLib() {
        var promise = new Promise(function (resolve, reject) {
            var settled = false;

            function settle() {
                settled = true;
            }

            function succeed() {
                if (!settled) {
                    settle();
                    runtimeReady = true;
                    resolve(window.libopenmpt);
                }
            }

            function fail(message) {
                if (settled) {
                    return;
                }

                settle();
                runtimeReady = false;

                // Only discard a runtime that has definitively failed; its
                // asynchronous work can no longer complete.
                if (window.libopenmpt === lib) {
                    window.libopenmpt = {};
                }
                if (libScript && libScript.parentNode) {
                    libScript.parentNode.removeChild(libScript);
                }
                libScript = null;
                if (libPromise === promise) {
                    libPromise = null;
                }
                reject(new Error(message));
            }

            if (runtimeReady && window.libopenmpt) {
                settle();
                resolve(window.libopenmpt);
                return;
            }

            var lib = window.libopenmpt || {};

            lib.onRuntimeInitialized = succeed;

            // Some failures abort the runtime instead of rejecting.
            lib.onAbort = function (reason) {
                fail('libopenmpt aborted' + (reason ? ': ' + reason : ''));
            };

            // Load the WebAssembly binary through our own promise chain so
            // failures are scoped to this runtime attempt instead of being
            // mistaken for unrelated unhandled rejections elsewhere on the
            // page. Emscripten's default path leaves fetch rejections
            // unhandled.
            lib.instantiateWasm = function (imports, successCallback) {
                fetch(base + 'libopenmpt/libopenmpt.wasm').then(function (response) {
                    if (!response.ok) {
                        throw new Error('Could not load libopenmpt (' + response.status + ')');
                    }

                    return response.arrayBuffer();
                }).then(function (bytes) {
                    return WebAssembly.instantiate(bytes, imports);
                }).then(function (result) {
                    successCallback(result.instance, result.module);
                }).catch(function () {
                    fail('libopenmpt failed to start');
                });

                return {};
            };

            window.libopenmpt = lib;

            var element = document.createElement('script');
            element.src = base + 'libopenmpt/libopenmpt.js';
            element.onerror = function () {
                fail('Could not load libopenmpt');
            };

            libScript = element;
            document.head.appendChild(element);
        });

        return promise;
    }

    function waitForLib(promise) {
        return new Promise(function (resolve, reject) {
            var settled = false;
            var timer = window.setTimeout(function () {
                if (!settled) {
                    settled = true;
                    reject(new Error('libopenmpt did not start'));
                }
            }, 20000);

            promise.then(function (lib) {
                if (!settled) {
                    settled = true;
                    window.clearTimeout(timer);
                    resolve(lib);
                }
            }, function (error) {
                if (!settled) {
                    settled = true;
                    window.clearTimeout(timer);
                    reject(error);
                }
            });
        });
    }

    function fetchSource(url) {
        return window.fetch(url).then(function (response) {
            if (!response.ok) {
                throw new Error('Could not load ' + url + ' (' + response.status + ')');
            }

            return response;
        });
    }

    function initializeEngine() {
        var ctx = audioContext();

        if (!ctx.audioWorklet || !window.AudioWorkletNode) {
            return Promise.reject(new Error('AudioWorklet is not supported'));
        }

        return Promise.all([
            fetchSource(base + 'libopenmpt/libopenmpt.js').then(function (response) {
                return response.text();
            }),
            fetchSource(base + 'cover-audio-worklet.js').then(function (response) {
                return response.text();
            }),
            fetchSource(base + 'libopenmpt/libopenmpt.wasm').then(function (response) {
                return response.arrayBuffer();
            })
        ]).then(function (results) {
            var source = [
                WORKLET_PRELUDE,
                results[0],
                results[1]
            ].join('\n');
            var url = URL.createObjectURL(new Blob([source], {
                type: 'application/javascript'
            }));

            return ctx.audioWorklet.addModule(url).then(function () {
                URL.revokeObjectURL(url);

                var node = new AudioWorkletNode(ctx, 'cover-audio', {
                    numberOfInputs: 0,
                    numberOfOutputs: 1,
                    outputChannelCount: [2]
                });

                engine = {
                    ctx: ctx,
                    node: node,
                    wasm: results[2],
                    token: 0,
                    pending: null
                };
                node.port.onmessage = onEngineMessage;
                // The node must be in the graph for its processor to start.
                // suspendAudio() suspends the context whenever playback is
                // idle, so silence callbacks do not keep running after pause,
                // track end or closing the dialog.
                node.connect(ctx.destination);

                return engine;
            }, function (error) {
                URL.revokeObjectURL(url);
                throw error;
            });
        });
    }

    function ensureEngine() {
        if (!enginePromise) {
            enginePromise = initializeEngine().catch(function (error) {
                enginePromise = null;
                throw error;
            });
        }

        return enginePromise;
    }

    function sendEngine(current, message) {
        if (current.engine && current.engine.node && current.token) {
            current.engine.node.port.postMessage(message);
        }
    }

    function sendTransport(current, message) {
        current.generation += 1;
        message.generation = current.generation;
        sendEngine(current, message);
    }

    function suspendAudio(current) {
        var suspended;

        if (current.ctx && current.ctx.state === 'running') {
            suspended = current.ctx.suspend();

            if (suspended && typeof suspended.catch === 'function') {
                suspended.catch(function () {});
            }
        }
    }

    function loadEngineModule(current, bytes) {
        var engineRef = current.engine;
        var token = engineRef.token + 1;
        var wasm = engineRef.wasm.slice(0);
        var module = bytes.slice().buffer;
        var previous = engineRef.pending;

        engineRef.token = token;
        current.token = token;

        if (previous) {
            engineRef.pending = null;
            previous.reject(new Error('Playback was interrupted'));
        }

        return new Promise(function (resolve, reject) {
            engineRef.pending = {
                token: token,
                resolve: resolve,
                reject: reject
            };
            engineRef.node.port.postMessage({
                type: 'load',
                token: token,
                wasm: wasm,
                module: module
            }, [wasm, module]);
        });
    }

    function onEngineMessage(event) {
        var data = event.data;
        var pending;

        if (!data) {
            return;
        }

        if (data.type === 'loaded') {
            if (engine && engine.pending && engine.pending.token === data.token) {
                pending = engine.pending;
                engine.pending = null;
                pending.resolve();
            }

            return;
        }

        if (data.type === 'error') {
            if (engine && engine.pending && engine.pending.token === data.token) {
                pending = engine.pending;
                engine.pending = null;
                pending.reject(new Error(data.error || 'libopenmpt failed'));

                return;
            }

            if (session && session.token === data.token) {
                fail(session);
            }

            return;
        }

        if (!session || session.token !== data.token) {
            return;
        }

        if (data.type === 'state') {
            if (data.generation !== session.generation) {
                return;
            }

            session.audio = data;

            if (session.seekPending && data.seekId === session.seekId) {
                session.seekPending = false;
                session.seeking = false;
            }

            if (!session.playing && session.render) {
                session.render(true);
            }
        } else if (data.type === 'ended') {
            if (data.generation !== session.generation) {
                return;
            }

            finish(session);
        }
    }

    function clock(seconds) {
        var total = Math.floor(seconds || 0);
        var minutes = Math.floor(total / 60);
        var rest = total % 60;

        return minutes + ':' + (rest < 10 ? '0' : '') + rest;
    }

    function build(media, title, withPattern) {
        var root = document.createElement('div');
        var canvas = document.createElement('canvas');
        var controls = document.createElement('div');
        var toggle = document.createElement('button');
        var seek = document.createElement('input');
        var time = document.createElement('span');
        var pattern = null;
        var meta = null;
        var channels = null;
        var viewport = null;
        var meters = null;
        var rows = null;

        root.className = 'cover-audio';
        canvas.className = 'cover-audio__canvas';
        controls.className = 'cover-audio__controls';

        if (withPattern) {
            pattern = document.createElement('div');
            meta = document.createElement('div');
            channels = document.createElement('div');
            viewport = document.createElement('div');
            rows = document.createElement('div');
            pattern.className = 'cover-pattern';
            meta.className = 'cover-pattern__meta';
            channels.className = 'cover-pattern__channels';
            viewport.className = 'cover-pattern__viewport';
            meters = document.createElement('div');
            meters.className = 'cover-pattern__meters';
            rows = document.createElement('div');
            rows.className = 'cover-pattern__rows';
            // A visualisation of the module, not readable content.
            pattern.setAttribute('aria-hidden', 'true');
            meters.setAttribute('aria-hidden', 'true');
            viewport.appendChild(meters);
            viewport.appendChild(rows);
            pattern.appendChild(meta);
            pattern.appendChild(channels);
            pattern.appendChild(viewport);
            root.appendChild(pattern);
        }

        toggle.type = 'button';
        toggle.className = 'cover-audio__toggle';
        toggle.setAttribute('data-state', 'paused');
        toggle.setAttribute('aria-label', 'Pause \u201c' + title + '\u201d');

        seek.type = 'range';
        seek.className = 'cover-audio__seek';
        seek.min = 0;
        seek.max = 1000;
        seek.value = 0;
        seek.step = 1;
        seek.disabled = true;
        seek.setAttribute('aria-label', 'Seek within \u201c' + title + '\u201d');
        seek.setAttribute('aria-valuetext', '0:00 / 0:00');

        time.className = 'cover-audio__time';
        time.textContent = '0:00 / 0:00';

        controls.appendChild(toggle);
        controls.appendChild(seek);
        controls.appendChild(time);

        if (!withPattern) {
            root.appendChild(canvas);
        }

        root.appendChild(controls);
        media.appendChild(root);

        return {
            root: root,
            canvas: canvas,
            toggle: toggle,
            seek: seek,
            time: time,
            pattern: pattern,
            meta: meta,
            channels: channels,
            viewport: viewport,
            meters: meters,
            rows: rows
        };
    }

    function clearPendingFocus() {
        if (focusListener) {
            document.removeEventListener('focusin', focusListener, true);
            focusListener = null;
        }

        pendingFocusSession = null;
        pendingFocusOrigin = null;
    }

    function armPendingFocus(current, origin) {
        clearPendingFocus();
        pendingFocusSession = current;
        pendingFocusOrigin = origin || null;
        focusListener = function (event) {
            if (!pendingFocusSession) {
                return;
            }

            if (event.target !== pendingFocusSession.ui.toggle) {
                clearPendingFocus();
            }
        };
        document.addEventListener('focusin', focusListener, true);
    }

    function restorePendingFocus(current) {
        var toggle;
        var active;

        if (!pendingFocusSession || pendingFocusSession !== current) {
            return;
        }

        toggle = current.ui.toggle;

        if (!toggle || toggle.disabled) {
            return;
        }

        active = document.activeElement;

        // If focus moved to something else while loading, leave it there.
        if (active && active !== document.body && active !== toggle &&
                active !== pendingFocusOrigin) {
            clearPendingFocus();
            return;
        }

        clearPendingFocus();
        toggle.focus();
    }

    function notify(current) {
        restorePendingFocus(current);

        if (current.onChange) {
            current.onChange(current.playing);
        }
    }

    function cleanup(current) {
        var pending;

        if (current.engine && current.token) {
            if (current.engine.pending && current.engine.pending.token === current.token) {
                pending = current.engine.pending;
                current.engine.pending = null;
                pending.reject(new Error('Playback stopped'));
            }

            current.engine.node.port.postMessage({
                type: 'unload',
                token: current.token
            });
            current.token = 0;
        }

        if (current.lib) {
            if (current.module) {
                current.lib._openmpt_module_destroy(current.module);
            }

            current.lib = null;
        }

        suspendAudio(current);
        current.module = null;
        current.started = false;
    }

    function fail(current) {
        if (!current || current.failed) {
            return;
        }

        window.cancelAnimationFrame(current.frame);
        current.playing = false;
        current.seeking = false;
        cleanup(current);
        current.failed = true;
        current.ui.root.classList.add('is-failed');
        current.ui.toggle.disabled = false;
        current.ui.toggle.setAttribute('data-state', 'failed');
        current.ui.toggle.textContent = 'Retry';
        current.ui.toggle.setAttribute('aria-label', 'Retry playing \u201c' + current.title + '\u201d');
        current.ui.time.textContent = 'Playback failed';
        notify(current);
    }

    function stop() {
        clearPendingFocus();

        if (!session) {
            return;
        }

        var finished = session;

        session = null;
        window.cancelAnimationFrame(finished.frame);
        cleanup(finished);

        if (finished.ui.root.parentNode) {
            finished.ui.root.parentNode.removeChild(finished.ui.root);
        }
    }

    function play(media, url, onChange, restoreFocus) {
        stop();

        var title = media.getAttribute('data-title') || document.title;
        var current = {
            title: title,
            onChange: typeof onChange === 'function' ? onChange : null,
            ctx: audioContext(),
            ui: build(media, title, media.id === 'cover-media'),
            patterns: {},
            patternRows: {},
            names: {},
            labels: [],
            channelInstruments: [],
            channelMemory: [],
            channelOldCmdEx: [],
            extension: (url.split(/[?#]/)[0].split('.').pop() || '').toLowerCase(),
            flow: null,
            flowInfo: null,
            lastInstrument: [],
            patternIndex: -1,
            orderIndex: -1,
            rowIndex: -1,
            columns: 0,
            currentRowElement: null,
            metaText: '',
            seeking: false,
            seekPending: false,
            seekId: 0,
            audio: {
                order: 0,
                pattern: 0,
                row: 0,
                position: 0,
                bpm: 0,
                vu: []
            },
            engine: null,
            token: 0,
            generation: 0,
            started: false,
            failed: false,
            bars: [],
            fills: [],
            fontSize: 0,
            windowRows: 0,
            centre: 0,
            lastTimeText: '',
            lastSeekValue: '',
            lastMeterTime: 0,
            initialSpeed: 6,
            initialTempo: 125
        };

        session = current;

        if (restoreFocus) {
            armPendingFocus(current, restoreFocus);
        }

        current.ui.toggle.disabled = true;
        current.ui.toggle.setAttribute('data-state', 'loading');
        current.ui.toggle.textContent = 'Loading\u2026';
        current.ui.toggle.setAttribute('aria-label', 'Loading \u201c' + title + '\u201d');
        current.ui.toggle.addEventListener('click', function () {
            if (current.failed) {
                play(media, url, onChange,
                    document.activeElement === current.ui.toggle ? current.ui.toggle : null);
            } else if (current.playing) {
                pause(current);
            } else {
                resume(current);
            }
        });

        Promise.all([loadLib(), window.fetch(url).then(function (response) {
            if (!response.ok) {
                throw new Error('Could not load the module (' + response.status + ')');
            }

            return response.arrayBuffer();
        }), ensureEngine()])
            .then(function (results) {
                if (session !== current) {
                    return;
                }

                var lib = results[0];
                var bytes = new Uint8Array(results[1]);
                var pointer = lib._malloc(bytes.length);

                lib.HEAPU8.set(bytes, pointer);
                current.lib = lib;
                current.module = lib._openmpt_module_create_from_memory(pointer, bytes.length, 0, 0, 0);
                lib._free(pointer);

                if (!current.module) {
                    throw new Error('libopenmpt could not read the module');
                }

                current.engine = results[2];

                return loadEngineModule(current, bytes).then(function () {
                    if (session !== current) {
                        return;
                    }

                    start(current);
                });
            })
            .catch(function () {
                if (session !== current) {
                    return;
                }

                fail(current);
            });
    }

    function start(current) {
        var lib = current.lib;
        var ui = current.ui;
        var module = current.module;

        current.duration = lib._openmpt_module_get_duration_seconds(module);
        current.channels = lib._openmpt_module_get_num_channels(module);
        current.initialSpeed = lib._openmpt_module_get_current_speed ?
            lib._openmpt_module_get_current_speed(module) : 6;
        current.initialTempo = lib._openmpt_module_get_current_tempo2 ?
            lib._openmpt_module_get_current_tempo2(module) : 125;
        current.audio = {
            order: lib._openmpt_module_get_current_order(module),
            pattern: lib._openmpt_module_get_current_pattern(module),
            row: lib._openmpt_module_get_current_row(module),
            position: lib._openmpt_module_get_position_seconds(module),
            bpm: lib._openmpt_module_get_current_estimated_bpm(module),
            vu: []
        };

        if (!ui.pattern) {
            // The inline player has no pattern columns to align to.
            measureMeters(current);
        }

        ui.seek.disabled = false;
        ui.seek.addEventListener('pointercancel', function () {
            current.seeking = false;
        });
        ui.seek.addEventListener('input', function () {
            current.seeking = true;
            current.lastTimeText = clock((ui.seek.value / 1000) * current.duration) +
                ' / ' + clock(current.duration);
            ui.time.textContent = current.lastTimeText;
            ui.seek.setAttribute('aria-valuetext', current.lastTimeText);
        });
        ui.seek.addEventListener('change', function () {
            current.seeking = true;
            current.seekPending = true;
            current.seekId += 1;
            sendTransport(current, {
                type: 'seek',
                token: current.token,
                seconds: (ui.seek.value / 1000) * current.duration,
                seekId: current.seekId,
                playing: current.playing
            });
            // Rebuild channel instruments by replaying the song's executed
            // playback path up to the seek target. The worklet's state reply
            // clears seeking and redraws once the new position is ready.
            current.flow = null;
            current.lastTimeText = '';
            current.lastSeekValue = '';
        });

        current.render = function (force) {
            var position = current.audio ? current.audio.position : 0;
            var now = window.performance && window.performance.now ?
                window.performance.now() : Date.now();
            var timeText;
            var seekText;

            // The meters do not need 60 fps updates; trimming them keeps the
            // tracker repaint cheap.
            if (!current.playing || force || now - current.lastMeterTime >= 30) {
                current.lastMeterTime = now;
                drawMeters(current);
            }

            // While the slider is being dragged, the reader owns it; otherwise
            // the loop would snap it back before `change` commits the seek.
            if (!current.seeking) {
                timeText = clock(position) + ' / ' + clock(current.duration);

                if (timeText !== current.lastTimeText) {
                    current.lastTimeText = timeText;
                    ui.time.textContent = timeText;
                    ui.seek.setAttribute('aria-valuetext', timeText);
                }

                seekText = String(Math.round((position / current.duration) * 1000));

                if (seekText !== current.lastSeekValue) {
                    current.lastSeekValue = seekText;
                    ui.seek.value = seekText;
                }
            }

            if (ui.pattern) {
                try {
                    updatePattern(current);
                } catch (error) {
                    ui.pattern.hidden = true;
                }
            }
        };

        ui.toggle.disabled = false;
        current.started = true;
        resume(current);
    }

    // ---- pattern view ----------------------------------------------------

    // Formats one pattern row lazily and caches its cell strings; formatting
    // a whole pattern up front caused periodic main-thread spikes when the
    // tracker crossed into a new order.
    function patternCells(current, pattern, row) {
        var lib = current.lib;
        var module = current.module;
        var rows = current.patterns[pattern];
        var cells;
        var channel;
        var pointer;

        if (!rows) {
            rows = [];
            current.patterns[pattern] = rows;
        }

        if (rows[row]) {
            return rows[row];
        }

        cells = [];
        for (channel = 0; channel < current.channels; channel += 1) {
            pointer = lib._openmpt_module_format_pattern_row_channel(module, pattern, row, channel, 0, 1);
            cells.push(readString(lib, pointer));

            if (pointer) {
                lib._openmpt_free_string(pointer);
            }
        }

        rows[row] = cells;

        return cells;
    }

    function instrumentName(current, number) {
        var lib = current.lib;
        var pointer;
        var name = '';
        var instruments;

        if (current.names[number] !== undefined) {
            return current.names[number];
        }

        if (lib._openmpt_module_get_instrument_name) {
            pointer = lib._openmpt_module_get_instrument_name(current.module, number - 1);
            name = readString(lib, pointer);

            if (pointer) {
                lib._openmpt_free_string(pointer);
            }
        }

        instruments = lib._openmpt_module_get_num_instruments ?
            lib._openmpt_module_get_num_instruments(current.module) : 0;

        // Instrument-mode modules (IT/MPTM) never fall back to a
        // same-numbered sample: it can be an unrelated sound.
        if (!name && !instruments && lib._openmpt_module_get_sample_name) {
            pointer = lib._openmpt_module_get_sample_name(current.module, number - 1);
            name = readString(lib, pointer);

            if (pointer) {
                lib._openmpt_free_string(pointer);
            }
        }

        current.names[number] = name.replace(/\s+/g, ' ').trim();

        return current.names[number];
    }

    // libopenmpt's formatted cell is `note instr volume effect` in 13 columns;
    // fitFont picks the longest prefix of that cell whose column fits the
    // modal at a readable size, so every channel is visible without clipping.
    var CELL_WIDTHS = [13, 9, 6, 3];
    var MIN_FONT = 6;

    function fitFont(current, columns) {
        var width = current.ui.viewport.clientWidth || 0;
        // Monospace advance per px of font size, plus the gutter (3 chars).
        var advance = 0.602;
        var prefix = CELL_WIDTHS[CELL_WIDTHS.length - 1];
        var size = 0;
        var index;
        var candidate;

        if (width) {
            for (index = 0; index < CELL_WIDTHS.length; index += 1) {
                candidate = (width / (3 + columns * (CELL_WIDTHS[index] + 1))) / advance;

                if (candidate >= MIN_FONT) {
                    prefix = CELL_WIDTHS[index];
                    size = candidate;
                    break;
                }
            }

            if (!size) {
                size = (width / (3 + columns * (prefix + 1))) / advance;
            }
        } else {
            size = 9;
        }

        size = Math.max(3, Math.min(40, size));
        current.prefix = prefix;
        current.fontSize = size;
        current.ui.pattern.style.setProperty('--pattern-font', size + 'px');
        current.ui.pattern.style.setProperty('--pattern-prefix', String(prefix));
    }

    function windowRows(current) {
        var height = current.ui.viewport.clientHeight || 0;
        var columns = Math.max(1, current.channels || 1);
        var limit = Math.min(401, Math.floor(8000 / columns));
        var count = Math.floor(height / ((current.fontSize || 9) * 1.35));

        // Keep the row count odd so the playhead stays on the centre row, and
        // cap the DOM size for very tall viewports / many channels.
        if (limit % 2 === 0) {
            limit -= 1;
        }

        if (count % 2 === 0) {
            count -= 1;
        }

        count = Math.min(count, limit);

        return Math.max(5, count);
    }

    function renderPattern(current, pattern, row, order, shift) {
        var ui = current.ui;
        var columns = current.channels;
        var rowCount;
        var reuse;
        var index;
        var channel;
        var line;
        var cells;
        var element;
        var fragment;
        var textColors = [];
        var fillColors = [];

        if (order === undefined || order < 0) {
            order = current.audio ? current.audio.order : 0;
        }

        fitFont(current, columns);
        rowCount = windowRows(current);
        reuse = current.columns === columns &&
            current.windowRows === rowCount &&
            ui.rows.childElementCount === rowCount &&
            current.currentRowElement !== null;

        current.columns = columns;
        current.windowRows = rowCount;
        current.centre = Math.floor(rowCount / 2);

        for (channel = 0; channel < columns; channel += 1) {
            textColors.push(tint(PALETTE[channel % PALETTE.length], 0.55));
            fillColors.push(rgba(PALETTE[channel % PALETTE.length], 0.32));
        }

        if (!reuse) {
            fragment = document.createDocumentFragment();
            ui.channels.textContent = '';
            ui.channels.appendChild(gutter());
            for (channel = 0; channel < columns; channel += 1) {
                cells = document.createElement('span');
                cells.className = 'cover-pattern__channel';
                cells.style.setProperty('--track-text', textColors[channel]);
                cells.textContent = current.labels[channel] || '';
                fragment.appendChild(cells);
            }
            ui.channels.appendChild(fragment);

            fragment = document.createDocumentFragment();
            ui.meters.textContent = '';
            ui.meters.appendChild(gutter());
            current.fills = [];
            for (channel = 0; channel < columns; channel += 1) {
                var meter = document.createElement('div');
                var fill = document.createElement('div');

                meter.className = 'cover-pattern__meter';
                fill.className = 'cover-pattern__meter-fill';
                fill.style.setProperty('--track-fill', fillColors[channel]);
                meter.appendChild(fill);
                fragment.appendChild(meter);
                current.fills.push(fill);
            }
            ui.meters.appendChild(fragment);

            fragment = document.createDocumentFragment();
            ui.rows.textContent = '';
            current.currentRowElement = null;
            for (index = 0; index < rowCount; index += 1) {
                line = document.createElement('div');
                line.className = 'cover-pattern__row';
                line.appendChild(gutter());
                for (channel = 0; channel < columns; channel += 1) {
                    cells = document.createElement('span');
                    cells.className = 'cover-pattern__cell';
                    cells.style.setProperty('--track-text', textColors[channel]);
                    line.appendChild(cells);
                }

                fragment.appendChild(line);
            }
            ui.rows.appendChild(fragment);
        } else {
            // Same layout: only refresh the channel headers and repaint the
            // rows in place instead of rebuilding the whole tracker DOM.
            for (channel = 0; channel < columns; channel += 1) {
                element = ui.channels.children[channel + 1];

                if (element) {
                    element.textContent = current.labels[channel] || '';
                }
            }
        }

        if (reuse && shift > 0 && shift < rowCount) {
            // A normal advance into the next pattern/order shifts the same
            // window by one row; recycle the rows instead of repainting all.
            current.orderIndex = order;
            current.patternIndex = pattern;
            current.rowIndex = row - shift;
            shiftRows(current, order, pattern, row, shift);
            current.rowIndex = row;
        } else {
            fillWindow(current, order, pattern, row, true);
        }
    }

    function gutter() {
        var element = document.createElement('span');

        element.className = 'cover-pattern__num';

        return element;
    }

    function rowsInPattern(current, pattern) {
        if (current.patternRows[pattern] === undefined) {
            current.patternRows[pattern] = current.lib._openmpt_module_get_pattern_num_rows(
                current.module, pattern
            );
        }

        return current.patternRows[pattern];
    }

    // Moves up or down the order list from the playing row, skipping entries
    // the module never plays, so neighbouring patterns fill the window around
    // the stationary playhead.
    function stepOrder(current, order, direction) {
        var count = current.lib._openmpt_module_get_num_orders(current.module);
        var next = order + direction;
        var limit = 64;

        while (next >= 0 && next < count && limit > 0) {
            if (current.lib._openmpt_module_is_order_skip_entry(current.module, next)) {
                next += direction;
                limit -= 1;
                continue;
            }

            return next;
        }

        return -1;
    }

    function displayRowAt(current, order, pattern, row, offset) {
        var lib = current.lib;
        var module = current.module;
        var targetOrder = order;
        var targetPattern = pattern;
        var targetRow = row + offset;
        var steps = 0;
        var cells;

        while (targetPattern >= 0 && targetRow >= rowsInPattern(current, targetPattern) && steps < 64) {
            targetRow -= rowsInPattern(current, targetPattern);
            targetOrder = stepOrder(current, targetOrder, 1);
            targetPattern = targetOrder < 0 ?
                -1 : lib._openmpt_module_get_order_pattern(module, targetOrder);
            steps += 1;
        }

        steps = 0;
        while (targetPattern >= 0 && targetRow < 0 && steps < 64) {
            targetOrder = stepOrder(current, targetOrder, -1);
            targetPattern = targetOrder < 0 ?
                -1 : lib._openmpt_module_get_order_pattern(module, targetOrder);

            if (targetPattern >= 0) {
                targetRow += rowsInPattern(current, targetPattern);
            }

            steps += 1;
        }

        if (targetPattern < 0 || targetRow < 0) {
            return null;
        }

        if (targetRow < 0 || targetRow >= rowsInPattern(current, targetPattern)) {
            return null;
        }

        cells = patternCells(current, targetPattern, targetRow);

        return {
            number: (targetRow < 10 ? '0' : '') + targetRow,
            cells: cells
        };
    }

    function paintRow(current, line, display) {
        var number = line.firstElementChild;
        var channel;
        var cell;
        var text;

        if (!display) {
            if (number.textContent !== '') {
                number.textContent = '';
            }

            for (channel = 0; channel < current.channels; channel += 1) {
                cell = line.children[channel + 1];

                if (cell.textContent !== '') {
                    cell.textContent = '';
                }
            }

            return;
        }

        if (number.textContent !== display.number) {
            number.textContent = display.number;
        }

        for (channel = 0; channel < current.channels; channel += 1) {
            cell = line.children[channel + 1];
            text = (display.cells[channel] || '').slice(0, current.prefix);

            if (cell.textContent !== text) {
                cell.textContent = text;
            }
        }
    }

    function setCurrentRow(current, element) {
        var previous = current.currentRowElement;

        if (previous === element) {
            return;
        }

        if (previous) {
            previous.classList.remove('is-current');
        }

        if (element) {
            element.classList.add('is-current');
        }

        current.currentRowElement = element;
    }

    function paintAllRows(current, order, pattern, row) {
        var lines = current.ui.rows.children;
        var index;

        for (index = 0; index < current.windowRows; index += 1) {
            paintRow(current, lines[index],
                displayRowAt(current, order, pattern, row, index - current.centre));
        }

        setCurrentRow(current, lines[current.centre]);
    }

    // Advance the visible window by recycling its top rows to the bottom
    // instead of rewriting every visible cell for each tracker row.
    function shiftRows(current, order, pattern, row, delta) {
        var rows = current.ui.rows;
        var centre = current.centre;
        var step;
        var offset;
        var line;

        for (step = 0; step < delta; step += 1) {
            line = rows.firstElementChild;
            rows.removeChild(line);
            rows.appendChild(line);
            offset = centre - delta + 1 + step;
            paintRow(current, line, displayRowAt(current, order, pattern, row, offset));
        }

        setCurrentRow(current, rows.children[centre]);
    }

    function fillWindow(current, order, pattern, row, force) {
        var delta = 0;

        if (!force && current.orderIndex === order &&
                current.patternIndex === pattern && current.rowIndex >= 0) {
            delta = row - current.rowIndex;
        }

        if (!force && delta > 0 && delta < current.windowRows) {
            shiftRows(current, order, pattern, row, delta);
        } else {
            paintAllRows(current, order, pattern, row);
        }

        current.orderIndex = order;
        current.patternIndex = pattern;
        current.rowIndex = row;
    }

    // Sample/instrument names stick until the channel starts something new.
    // Labels follow the executed playback path so jumps, pattern breaks and
    // pattern loops skip the rows they really skip, both while playing and
    // when rebuilding the headers after a seek.
    function labelFor(current, number) {
        var name;

        if (!number) {
            return '';
        }

        name = instrumentName(current, number);

        if (name) {
            return name;
        }

        // Unnamed instrument/sample: show its hexadecimal ID.
        return (number < 16 ? '0' : '') + number.toString(16).toUpperCase();
    }

    function setLabel(current, channel, number) {
        var text = labelFor(current, number);

        current.labels[channel] = text;

        if (current.ui.channels && current.ui.channels.children[channel + 1]) {
            current.ui.channels.children[channel + 1].textContent = text;
        }
    }

    function refreshHeaders(current) {
        var index;

        if (!current.ui.channels) {
            return;
        }

        for (index = 0; index < current.channels; index += 1) {
            if (current.ui.channels.children[index + 1]) {
                current.ui.channels.children[index + 1].textContent = current.labels[index] || '';
            }
        }
    }

    function flowInfo(current) {
        var lib = current.lib;
        var module = current.module;
        var info;
        var count;
        var index;

        if (current.flowInfo) {
            return current.flowInfo;
        }

        count = lib._openmpt_module_get_num_orders(module);
        info = {
            orders: [],
            rows: {},
            numPatterns: lib._openmpt_module_get_num_patterns(module)
        };

        for (index = 0; index < count; index += 1) {
            info.orders.push({
                skip: !!lib._openmpt_module_is_order_skip_entry(module, index),
                stop: !!(lib._openmpt_module_is_order_stop_entry &&
                    lib._openmpt_module_is_order_stop_entry(module, index)),
                pattern: lib._openmpt_module_get_order_pattern(module, index)
            });
        }

        info.rowsOf = function (pattern) {
            if (info.rows[pattern] === undefined) {
                info.rows[pattern] = lib._openmpt_module_get_pattern_num_rows(module, pattern);
            }

            return info.rows[pattern];
        };

        info.validPattern = function (pattern) {
            if (pattern < 0 || pattern >= info.numPatterns) {
                return false;
            }

            if (info.rowsOf(pattern) <= 0) {
                return false;
            }

            if (lib._openmpt_module_is_pattern_skip_item &&
                    lib._openmpt_module_is_pattern_skip_item(module, pattern)) {
                return false;
            }

            return true;
        };

        current.flowInfo = info;

        return info;
    }

    function normalizeFlow(current, order, row) {
        var info = flowInfo(current);
        var pattern;
        var guard = 0;

        while (guard < 1000) {
            guard += 1;

            if (order < 0 || order >= info.orders.length) {
                return null;
            }

            if (!info.orders[order].skip && !info.orders[order].stop &&
                    info.validPattern(info.orders[order].pattern)) {
                break;
            }

            order += 1;
        }

        if (guard >= 1000 || order >= info.orders.length) {
            return null;
        }

        pattern = info.orders[order].pattern;

        if (row < 0) {
            row = 0;
        }

        if (row >= info.rowsOf(pattern)) {
            row = 0;
        }

        return { order: order, row: row, pattern: pattern };
    }

    function extendedFlowParam(current, pattern, row, channel) {
        var lib = current.lib;
        var module = current.module;
        var value = lib._openmpt_module_get_pattern_row_channel_command(
            module, pattern, row, channel, 5
        );
        var next = row + 1;

        if (next < flowInfo(current).rowsOf(pattern) &&
                lib._openmpt_module_get_pattern_row_channel_command(
                    module, pattern, next, channel, 3
                ) === 34) {
            value = (value << 8) | lib._openmpt_module_get_pattern_row_channel_command(
                module, pattern, next, channel, 5
            );
        }

        return value;
    }

    function scanFlowRow(current, pattern, row) {
        var lib = current.lib;
        var module = current.module;
        var channel;
        var note;
        var instrument;
        var command;
        var param;

        for (channel = 0; channel < current.channels; channel += 1) {
            note = lib._openmpt_module_get_pattern_row_channel_command(
                module, pattern, row, channel, 0
            );
            instrument = lib._openmpt_module_get_pattern_row_channel_command(
                module, pattern, row, channel, 1
            );

            if (current.extension === 's3m') {
                command = lib._openmpt_module_get_pattern_row_channel_command(
                    module, pattern, row, channel, 3
                );
                param = lib._openmpt_module_get_pattern_row_channel_command(
                    module, pattern, row, channel, 5
                );

                if (command === 19 || command === 20) {
                    if (!param) {
                        param = current.channelOldCmdEx[channel] || 0;
                    } else {
                        current.channelOldCmdEx[channel] = param;
                    }

                    // Scream Tracker 3 ignores cells with SD0 completely.
                    if ((param & 0xf0) === 0xd0 && (param & 0x0f) === 0) {
                        continue;
                    }
                }
            }

            if (instrument) {
                current.channelMemory[channel] = instrument;
            }

            // Only musical notes (1-128) carry the remembered instrument
            // into the header; note-off/cut/fade and other special commands
            // must not change the displayed instrument.
            if (!note || note > 128) {
                continue;
            }

            instrument = current.channelMemory[channel] || 0;

            if (!instrument || current.channelInstruments[channel] === instrument) {
                continue;
            }

            current.channelInstruments[channel] = instrument;
            setLabel(current, channel, instrument);
        }
    }

    // Works out the next row the player will execute from (order, row),
    // applying position jumps, pattern breaks and pattern loops with the same
    // command semantics as libopenmpt.
    function nextFlowRow(current, order, pattern, row, state) {
        var lib = current.lib;
        var module = current.module;
        var info = flowInfo(current);
        var type = current.extension;
        var breakRow = -1;
        var posJump = -1;
        var loopRow = -1;
        var nextOrder = order;
        var nextRow = row + 1;
        var targetOrder;
        var targetRow;
        var broke = false;
        var rows = info.rowsOf(pattern);
        var channel;
        var command;
        var param;
        var loop;
        var loopIndex;
        var frameDelay = 0;
        var patternDelay = 0;
        var tempoOps = [];
        var minTempo = (type === 'mod' || type === 'xm') ? 1 : 32;
        var tempoParam;

        for (channel = 0; channel < current.channels; channel += 1) {
            command = lib._openmpt_module_get_pattern_row_channel_command(
                module, pattern, row, channel, 3
            );

            if (!command) {
                continue;
            }

            param = lib._openmpt_module_get_pattern_row_channel_command(
                module, pattern, row, channel, 5
            );

            if (command === 16) {
                if (param > 0) {
                    state.speed = param;
                }
            } else if (command === 17) {
                tempoParam = param;

                if (type === 's3m' || type === 'it') {
                    if (tempoParam) {
                        state.tempoMemory[channel] = tempoParam;
                    } else {
                        tempoParam = state.tempoMemory[channel] || 0;
                    }
                }

                if (tempoParam >= minTempo) {
                    tempoOps.push({ set: true, value: tempoParam });
                } else {
                    tempoOps.push({ set: false, value: tempoParam });
                }
            } else if (command === 12) {
                posJump = extendedFlowParam(current, pattern, row, channel);

                if ((type === 'mod' || type === 'xm') && breakRow !== -1) {
                    breakRow = 0;
                }
            } else if (command === 14) {
                // ST3 ignores invalid pattern breaks.
                if (type === 's3m' && param >= 64) {
                    continue;
                }

                breakRow = extendedFlowParam(current, pattern, row, channel) & 0xffff;
            } else if (command === 19 && (param & 0xf0) === 0xe0) {
                // EEx: pattern delay (row repeats 1 + x times).
                patternDelay = 1 + (param & 0x0f);
            } else if (command === 20 && (param & 0xf0) === 0x60) {
                // S6x: fine pattern delay, added in ticks.
                frameDelay += param & 0x0f;
            } else if (command === 20 && (param & 0xf0) === 0xe0) {
                // SEx: pattern delay; IT/S3M only honour the first one.
                if (!patternDelay && (type !== 's3m' || (param & 0x0f) !== 0)) {
                    patternDelay = 1 + (param & 0x0f);
                }
            } else if ((command === 19 && (param & 0xf0) === 0x60) ||
                    (command === 20 && (param & 0xf0) === 0xb0)) {
                loop = param & 0x0f;
                loopIndex = type === 's3m' ? 0 : channel;

                if (!loop) {
                    state.loopStart[loopIndex] = row;
                    continue;
                }

                if (state.loopCount[loopIndex]) {
                    state.loopCount[loopIndex] -= 1;

                    if (!state.loopCount[loopIndex]) {
                        if (type === 'it' || type === 's3m') {
                            state.loopStart[loopIndex] = row + 1;
                        }

                        continue;
                    }
                } else {
                    state.loopCount[loopIndex] = loop;
                }

                if (state.loopStart[loopIndex] !== -1) {
                    loopRow = state.loopStart[loopIndex];

                    // In IT, a pattern loop takes precedence over a
                    // position jump on a channel to its left.
                    if (type === 'it') {
                        posJump = -1;
                    }
                }
            }
        }

        if ((breakRow !== -1 || posJump !== -1) && loopRow === -1) {
            targetOrder = posJump !== -1 ? posJump : order + 1;
            targetRow = breakRow !== -1 ? breakRow : 0;

            if (targetOrder >= info.orders.length) {
                targetOrder = lib._openmpt_module_get_restart_order ?
                    lib._openmpt_module_get_restart_order(module, 0) : 0;
            }

            if (posJump !== -1 && targetOrder !== order && type !== 'mod') {
                for (channel = 0; channel < current.channels; channel += 1) {
                    state.loopCount[channel] = 0;
                }
            }

            nextOrder = targetOrder;
            nextRow = targetRow;
            broke = true;
        } else if (loopRow !== -1) {
            nextOrder = order;
            nextRow = loopRow;

            if (loopRow >= rows) {
                nextOrder += 1;
                nextRow = 0;
            }
        } else if (nextRow >= rows) {
            nextOrder = order + 1;
            nextRow = 0;
        }

        // ST3 resets pattern loop starts on a pattern transition.
        if (type === 's3m' && (broke || nextRow === 0)) {
            for (channel = 0; channel < current.channels; channel += 1) {
                state.loopStart[channel] = 0;
            }
        }

        computeRowDuration(state, type, frameDelay, patternDelay, tempoOps);

        return normalizeFlow(current, nextOrder, nextRow);
    }

    function computeRowDuration(state, type, frameDelay, patternDelay, tempoOps) {
        var baseTicks = Math.max(1, state.speed || 1) + frameDelay;
        var repeats = Math.max(patternDelay, 1);
        var duration = 0;
        var firstTick;
        var op;
        var index;
        var diff;
        var tick;
        var repeat;
        var tempoOnSecondTick = type === 'mod';
        var apply;

        if (!tempoOps.length) {
            state.rowDuration = baseTicks * repeats * 2.5 / state.tempo;
            return;
        }

        for (repeat = 0; repeat < repeats; repeat += 1) {
            for (tick = 0; tick < baseTicks; tick += 1) {
                // OpenMPT resumes first-tick behaviour for each sub-row of a
                // pattern delay on IT/S3M, while XM/MOD only treat the first
                // tick of the whole row as first-tick.
                firstTick = tick === 0 &&
                    ((type !== 'xm' && type !== 'mod') || repeat === 0);

                for (index = 0; index < tempoOps.length; index += 1) {
                    op = tempoOps[index];

                    if (op.set) {
                        // ProTracker sets tempo after the first tick.
                        apply = tempoOnSecondTick ? !firstTick : firstTick;

                        if (apply) {
                            state.tempo = Math.max(32, Math.min(255, op.value));
                        }
                    } else if (!firstTick) {
                        diff = op.value & 0x0f;

                        if ((op.value & 0xf0) === 0x10) {
                            state.tempo = Math.min(255, state.tempo + diff);
                        } else {
                            state.tempo = Math.max(32, state.tempo - diff);
                        }
                    }
                }

                duration += state.tempo > 0 ? 2.5 / state.tempo : 0;
            }
        }

        state.rowDuration = duration;
    }

    function createFlowState(current) {
        var state = {
            loopStart: [],
            loopCount: [],
            visited: {},
            tempoMemory: [],
            speed: current.initialSpeed || 6,
            tempo: current.initialTempo || 125,
            rowDuration: 0,
            rowStart: 0,
            time: 0
        };
        var first = normalizeFlow(current, 0, 0);
        var index;

        for (index = 0; index < current.channels; index += 1) {
            state.loopStart.push(0);
            state.loopCount.push(0);
            state.tempoMemory.push(0);
        }

        return {
            state: state,
            order: -1,
            row: -1,
            nextOrder: first ? first.order : null,
            nextRow: first ? first.row : null
        };
    }

    // Walks from the flow's next unprocessed row through the executed rows
    // until (targetOrder, targetRow) has been applied. When rebuilding from a
    // seek, `targetTime` selects the right visit to a row repeated by a
    // pattern loop instead of stopping at its first occurrence.
    function walkFlow(current, flow, targetOrder, targetRow, targetTime) {
        var info = flowInfo(current);
        var steps = 0;
        var pattern;
        var visitKey;
        var lastOrder;
        var lastRow;
        var next;
        var duration;

        while (steps < 20000) {
            if (flow.nextOrder === null || flow.nextOrder >= info.orders.length) {
                return false;
            }

            visitKey = flow.nextOrder + ':' + flow.nextRow + ':' + flow.state.loopCount.join(',');

            // The player stops a looping song at the first repeated
            // (order, row, loop counts) state.
            if (flow.state.visited[visitKey]) {
                return false;
            }

            flow.state.visited[visitKey] = true;
            steps += 1;
            pattern = info.orders[flow.nextOrder].pattern;
            lastOrder = flow.nextOrder;
            lastRow = flow.nextRow;

            scanFlowRow(current, pattern, lastRow);

            next = nextFlowRow(current, lastOrder, pattern, lastRow, flow.state);
            duration = flow.state.rowDuration;

            if (!(duration > 0) || !isFinite(duration)) {
                duration = 0;
            }

            flow.state.time += duration;
            flow.state.rowStart = flow.state.time - duration;
            flow.order = lastOrder;
            flow.row = lastRow;
            flow.nextOrder = next ? next.order : null;
            flow.nextRow = next ? next.row : null;

            if (lastOrder === targetOrder && lastRow === targetRow) {
                if (targetTime === undefined || targetTime < flow.state.time + 0.02) {
                    return true;
                }
            }
        }

        return false;
    }

    // Replays the song from the start along its executed playback path up to
    // (order, row) at `time` to rebuild what each channel has loaded.
    function rebuildLabels(current, order, row, time) {
        var index;
        var flow;
        var info;

        for (index = 0; index < current.channels; index += 1) {
            current.channelInstruments[index] = 0;
            current.channelMemory[index] = 0;
            current.channelOldCmdEx[index] = 0;
            current.labels[index] = '';
        }

        refreshHeaders(current);

        flow = createFlowState(current);
        current.flow = flow;

        if (!walkFlow(current, flow, order, row, time)) {
            // A position reported by libopenmpt should always be reachable;
            // as a last resort at least scan the row itself.
            info = flowInfo(current);

            if (info.orders[order] && !info.orders[order].skip &&
                    !info.orders[order].stop &&
                    info.validPattern(info.orders[order].pattern)) {
                scanFlowRow(current, info.orders[order].pattern, row);
                refreshHeaders(current);
            }
        }
    }

    function advanceLabels(current, order, row) {
        var time = current.audio ? current.audio.position : 0;
        var flow = current.flow;

        if (!flow) {
            rebuildLabels(current, order, row, time);
            return;
        }

        // A background tab can skip animation frames across a complete
        // pattern-loop iteration and return to the same (order, row). Only
        // trust the cached visit while playback time is still inside it.
        if (flow.order === order && flow.row === row &&
                time >= flow.state.rowStart - 0.02 &&
                time < flow.state.time + 0.02) {
            return;
        }

        if (!walkFlow(current, flow, order, row, time)) {
            rebuildLabels(current, order, row, time);
        }
    }

    function updatePattern(current) {
        var audio = current.audio || {};
        var pattern = audio.pattern;
        var row = audio.row;
        var order = audio.order;
        var normalized;
        var bpm;
        var meta;

        // A paused seek can land exactly on a skip/invalid order entry; show
        // the next playable row instead of a blank tracker until playback
        // advances past it.
        if (pattern < 0 || !flowInfo(current).validPattern(pattern)) {
            normalized = normalizeFlow(current, order, row);

            if (normalized) {
                order = normalized.order;
                pattern = normalized.pattern;
                row = normalized.row;
            }
        }

        bpm = Math.round(audio.bpm || 0);
        meta = 'ord ' + (order + 1) + ' \u00b7 pat ' + (pattern + 1) + ' \u00b7 ' + bpm + ' bpm';

        advanceLabels(current, order, row);

        if (current.currentRowElement === null || current.windowRows === 0) {
            renderPattern(current, pattern, row, order, 0);
        } else if (pattern !== current.patternIndex || order !== current.orderIndex) {
            var previousOrder = current.orderIndex;
            var previousPattern = current.patternIndex;
            var previousRow = current.rowIndex;
            var shift = 0;

            if (previousPattern >= 0) {
                if (pattern === previousPattern && order === previousOrder && row > previousRow) {
                    shift = row - previousRow;
                } else if (order === stepOrder(current, previousOrder, 1) && row >= 0) {
                    shift = rowsInPattern(current, previousPattern) - previousRow + row;
                }
            }

            if (shift > 0 && shift < current.windowRows && current.columns === current.channels) {
                shiftRows(current, order, pattern, row, shift);
                current.orderIndex = order;
                current.patternIndex = pattern;
                current.rowIndex = row;
            } else {
                fillWindow(current, order, pattern, row, true);
            }
        } else if (row !== current.rowIndex) {
            fillWindow(current, order, pattern, row, false);
        }

        if (meta !== current.metaText) {
            current.metaText = meta;
            current.ui.meta.textContent = meta;
        }
    }

    // ---- per-channel meters ---------------------------------------------

    function measureMeters(current) {
        var rect = current.ui.canvas.getBoundingClientRect();
        var headers = current.ui.channels ?
            current.ui.channels.querySelectorAll('.cover-pattern__channel') : [];
        var width = current.ui.canvas.clientWidth;
        var index;

        if (!rect.width) {
            current.bars = [];
            return;
        }

        if (headers.length) {
            current.bars = Array.prototype.map.call(headers, function (element) {
                var box = element.getBoundingClientRect();

                return { x: box.left - rect.left, width: box.width };
            });

            return;
        }

        // No pattern view (inline player): spread the meters over the canvas.
        current.bars = [];
        for (index = 0; index < current.channels; index += 1) {
            current.bars.push({
                x: (width / current.channels) * index,
                width: width / current.channels
            });
        }
    }

    function vu(current, channel) {
        return current.audio && current.audio.vu ?
            (current.audio.vu[channel] || 0) : 0;
    }

    function drawMeters(current) {
        var canvas = current.ui.canvas;
        var width;
        var height;
        var ratio;
        var context2d;
        var index;
        var bar;
        var barWidth;
        var level;

        if (!current.module) {
            return;
        }

        if (current.ui.meters) {
            for (index = 0; index < current.fills.length; index += 1) {
                current.fills[index].style.transform = 'scaleY(' + vu(current, index).toFixed(3) + ')';
            }

            return;
        }

        width = canvas.clientWidth;
        height = canvas.clientHeight;
        ratio = window.devicePixelRatio || 1;
        context2d = canvas.getContext('2d');

        if (!width || !height || !context2d) {
            return;
        }

        if (!current.bars.length) {
            measureMeters(current);
        }

        if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
            canvas.width = Math.round(width * ratio);
            canvas.height = Math.round(height * ratio);
        }

        context2d.setTransform(ratio, 0, 0, ratio, 0, 0);
        context2d.clearRect(0, 0, width, height);

        for (index = 0; index < current.bars.length && index < current.channels; index += 1) {
            bar = current.bars[index];
            level = vu(current, index);

            if (level < 0.005) {
                continue;
            }

            context2d.fillStyle = PALETTE[index % PALETTE.length];
            context2d.globalAlpha = 0.9;
            barWidth = Math.min(bar.width * 0.7, 24);
            context2d.fillRect(
                bar.x + (bar.width - barWidth) / 2,
                height - level * height,
                barWidth,
                level * height
            );
        }

        context2d.globalAlpha = 1;
    }

    // ---- transport -------------------------------------------------------

    function pause(current) {
        if (!current.playing) {
            return;
        }

        current.playing = false;
        window.cancelAnimationFrame(current.frame);
        sendTransport(current, {
            type: 'pause',
            token: current.token
        });
        suspendAudio(current);
        current.ui.toggle.setAttribute('data-state', 'paused');
        current.ui.toggle.textContent = '';
        current.ui.toggle.setAttribute('aria-label', 'Play \u201c' + current.title + '\u201d');
        current.render();
        notify(current);
    }

    function resume(current) {
        var resumed;

        if (current.playing) {
            return;
        }

        // The context may have been suspended (e.g. on mobile backgrounding)
        // while paused; this runs from the Play click, so resuming is allowed.
        if (current.ctx.state === 'suspended') {
            resumed = current.ctx.resume();

            if (resumed && typeof resumed.catch === 'function') {
                resumed.catch(function () {});
            }
        }

        current.playing = true;
        sendTransport(current, {
            type: 'play',
            token: current.token
        });
        current.ui.toggle.setAttribute('data-state', 'playing');
        current.ui.toggle.textContent = '';
        current.ui.toggle.setAttribute('aria-label', 'Pause \u201c' + current.title + '\u201d');
        loop(current);
        notify(current);
    }

    function finish(current) {
        if (session !== current) {
            return;
        }

        current.playing = false;
        window.cancelAnimationFrame(current.frame);
        suspendAudio(current);
        current.ui.toggle.setAttribute('data-state', 'paused');
        current.ui.toggle.textContent = '';
        current.ui.toggle.setAttribute('aria-label', 'Play \u201c' + current.title + '\u201d');
        current.seeking = false;
        current.seekPending = false;
        // The engine rewound to the start and sent its state first: drop the
        // old walk state so the tracker redraws row 0 with its headers.
        current.flow = null;
        current.lastTimeText = '';
        current.lastSeekValue = '';
        current.render(true);
        notify(current);
    }

    function loop(current) {
        if (session !== current || !current.playing) {
            return;
        }

        current.frame = window.requestAnimationFrame(function () {
            current.render();
            loop(current);
        });
    }

    function active() {
        return Boolean(session && session.started);
    }

    function toggle() {
        if (!active()) {
            return false;
        }

        if (session.playing) {
            pause(session);
        } else {
            resume(session);
        }

        return session.playing;
    }

    // Full screen (or a resized window) changes how wide the pattern is, so
    // refit the font and row count when that happens.
    function relayout() {
        if (!session) {
            return;
        }

        if (!session.ui.pattern) {
            // Inline player: its meters are measured against the canvas width.
            measureMeters(session);
            drawMeters(session);
            return;
        }

        if (session.patternIndex < 0) {
            return;
        }

        renderPattern(session, session.patternIndex,
            session.rowIndex < 0 ? 0 : session.rowIndex, session.orderIndex);
        drawMeters(session);
    }

    // Posts without cover art get a compact player in the Listen row instead.
    function initInline() {
        var hosts = document.querySelectorAll('.inline-audio');
        var index;

        for (index = 0; index < hosts.length; index += 1) {
            (function (host) {
                var button = host.querySelector('.inline-audio__play');

                if (!button) {
                    return;
                }

                button.addEventListener('click', function () {
                    var restoreFocus = document.activeElement === button ? button : null;

                    host.removeChild(button);
                    play(
                        host,
                        host.getAttribute('data-module'),
                        null,
                        restoreFocus
                    );
                });
            }(hosts[index]));
        }
    }

    window.addEventListener('resize', relayout);
    document.addEventListener('fullscreenchange', relayout);

    window.CoverAudio = {
        play: play,
        stop: stop,
        active: active,
        toggle: toggle
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initInline);
    } else {
        initInline();
    }
})(window, document);
