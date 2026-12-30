(function (document) {
    'use strict';

    // The play button on the cover art opens #cover-art and starts whichever
    // source the track has: SoundCloud by default (see `data-default`), or the
    // YouTube embed, or the tracker module played over the artwork by
    // cover-audio.js. A small switcher appears when more than one is available.
    //
    // The SoundCloud widget is created and buffered as soon as the cover art is
    // hovered or the dialog opens, so pressing play only has to tell it to
    // start rather than wait for the iframe to load.

    var current = null;
    var soundcloud = { frame: null, widget: null, ready: false, pending: false, autoplay: false };
    var api = null;

    function loadApi(callback) {
        if (window.SC && window.SC.Widget) {
            callback();
            return;
        }

        if (!api) {
            api = [];
            api.push(callback);

            var element = document.createElement('script');
            element.src = 'https://w.soundcloud.com/player/api.js';
            element.onload = function () {
                var queue = api;

                api = [];
                queue.forEach(function (fn) {
                    fn();
                });
            };
            element.onerror = function () {
                api = null;
            };
            document.head.appendChild(element);

            return;
        }

        api.push(callback);
    }

    function soundcloudUrl(autoplay) {
        return 'https://w.soundcloud.com/player/?url=' +
            encodeURIComponent(current.media.getAttribute('data-soundcloud')) +
            '&auto_play=' + (autoplay ? 'true' : 'false') +
            '&visual=true&color=%2341228e&inverse=true&hide_related=true&show_comments=false';
    }

    function widgetReady() {
        soundcloud.ready = true;
        soundcloud.autoplay = false;

        if (soundcloud.pending) {
            soundcloud.pending = false;
            soundcloud.widget.play();
        }
    }

    function preloadSoundcloud() {
        if (!current || !current.media.getAttribute('data-soundcloud') || soundcloud.frame) {
            return;
        }

        var frame = document.createElement('iframe');

        frame.className = 'is-preload';
        frame.setAttribute('type', 'text/html');
        frame.setAttribute('src', soundcloudUrl(false));
        frame.setAttribute('frameborder', '0');
        frame.setAttribute('allow', 'autoplay; encrypted-media');
        frame.setAttribute('title', 'SoundCloud player');
        current.media.appendChild(frame);
        soundcloud.frame = frame;

        loadApi(function () {
            if (!window.SC || !window.SC.Widget || soundcloud.widget) {
                return;
            }

            var probe;
            var attempts = 0;

            soundcloud.widget = window.SC.Widget(frame);
            soundcloud.widget.bind(window.SC.Widget.Events.READY, widgetReady);

            // The widget may have finished loading before api.js was ready, in
            // which case READY has already fired; poll it until it answers.
            probe = window.setInterval(function () {
                attempts += 1;

                if (soundcloud.ready || attempts > 25) {
                    window.clearInterval(probe);
                    return;
                }

                soundcloud.widget.isPaused(function () {
                    window.clearInterval(probe);
                    widgetReady();
                });
            }, 200);
        });
    }

    function stopSoundcloud() {
        soundcloud.pending = false;

        if (soundcloud.widget && soundcloud.ready) {
            soundcloud.widget.pause();
            soundcloud.autoplay = false;
        } else if (soundcloud.frame && (!soundcloud.widget || soundcloud.autoplay)) {
            // Without a ready Widget API, pause() is a no-op and the fallback
            // iframe may have been loaded with auto_play=true. Reloading the
            // non-autoplay URL guarantees hidden playback cannot start when
            // widget readiness races with closing or switching the dialog.
            soundcloud.frame.setAttribute('src', soundcloudUrl(false));
            soundcloud.autoplay = false;
        }

        if (soundcloud.frame) {
            soundcloud.frame.classList.add('is-preload');
        }
    }

    function stop() {
        if (!current) {
            return;
        }

        current.media.classList.remove('is-playing');
        current.media.classList.remove('is-visualising');
        stopSoundcloud();

        if (current.frame) {
            current.frame.remove();
            current.frame = null;
        }

        if (window.CoverAudio) {
            window.CoverAudio.stop();
        }

        current.playing = null;
        setButton('paused');
        mark(current.media.getAttribute('data-default') || 'module');
    }

    // The big central button doubles as play/pause for the module player.
    function setButton(state) {
        var button = current && current.media.querySelector('#cover-play');
        var label;

        if (!button) {
            return;
        }

        label = state === 'playing' ? 'Pause' : (state === 'loading' ? 'Loading' : 'Play');
        label = label + ' \u201c' + (current.media.getAttribute('data-title') || '') + '\u201d';
        button.setAttribute('data-state', state);
        button.setAttribute('aria-label', label);
        button.setAttribute('data-tooltip', label);
        button.disabled = state === 'loading';
    }

    function mark(source) {
        var buttons = document.querySelectorAll('.cover-sources [data-source]');
        var index;

        for (index = 0; index < buttons.length; index += 1) {
            buttons[index].setAttribute('aria-pressed', String(buttons[index].getAttribute('data-source') === source));
        }
    }

    function playVideo() {
        var id = current.media.getAttribute('data-video');
        var frame;

        // Only ever interpolate a plain YouTube id into the embed URL.
        if (!/^[A-Za-z0-9_-]{6,20}$/.test(id)) {
            return;
        }

        frame = document.createElement('iframe');
        frame.setAttribute('type', 'text/html');
        frame.setAttribute('src', 'https://www.youtube.com/embed/' + encodeURIComponent(id) + '?autoplay=1');
        frame.setAttribute('frameborder', '0');
        frame.setAttribute('allow', 'autoplay; encrypted-media');
        frame.setAttribute('allowfullscreen', '');
        frame.setAttribute('title', 'YouTube video');

        current.media.classList.add('is-playing');
        current.media.appendChild(frame);
        current.frame = frame;
    }

    function playSoundcloud() {
        preloadSoundcloud();
        current.media.classList.add('is-playing');
        soundcloud.frame.classList.remove('is-preload');

        if (!soundcloud.widget) {
            // api.js did not load; let the widget autoplay by itself instead.
            soundcloud.autoplay = true;
            soundcloud.frame.setAttribute('src', soundcloudUrl(true));
        } else if (soundcloud.ready) {
            soundcloud.widget.play();
        } else {
            soundcloud.pending = true;
        }
    }

    function play(source, restoreFocus) {
        stop();

        if (source === 'video') {
            playVideo();
        } else if (source === 'soundcloud') {
            playSoundcloud();
        } else if (source === 'module' && window.CoverAudio) {
            current.media.classList.add('is-visualising');
            setButton('loading');
            window.CoverAudio.play(
                current.media,
                current.media.getAttribute('data-module'),
                function (playing) {
                    setButton(playing ? 'playing' : 'paused');
                },
                restoreFocus
            );
        } else {
            return;
        }

        current.playing = source;
        mark(source);

        if (restoreFocus) {
            if (source === 'video' && current.frame) {
                current.frame.focus();
            } else if (source === 'soundcloud' && soundcloud.frame) {
                soundcloud.frame.focus();
            }
        }
    }

    function fullscreenElement() {
        return document.fullscreenElement || document.webkitFullscreenElement || null;
    }

    function exitFullscreen() {
        if (document.exitFullscreen) {
            document.exitFullscreen();
        } else if (document.webkitExitFullscreen) {
            document.webkitExitFullscreen();
        }
    }

    function updateFullscreenButton() {
        var button = current && current.fullscreen;
        var active = Boolean(current && current.screen && fullscreenElement() === current.screen);
        var label = active ? 'Exit full screen' : 'Enter full screen';

        if (!button) {
            return;
        }

        button.setAttribute('aria-label', label);
        button.setAttribute('aria-pressed', String(active));
    }

    function toggleFullscreen() {
        // Chrome refuses <dialog> elements as fullscreen targets ("Dialog
        // elements are invalid"), so the article inside it goes fullscreen.
        var screen = current && current.screen;
        var result;

        if (!screen) {
            return;
        }

        if (fullscreenElement() === screen) {
            exitFullscreen();
        } else if (screen.requestFullscreen) {
            result = screen.requestFullscreen();
        } else if (screen.webkitRequestFullscreen) {
            result = screen.webkitRequestFullscreen();
        }

        if (result && typeof result.catch === 'function') {
            result.catch(function () {});
        }
    }

    function initCover() {
        var media = document.querySelector('#cover-media');
        var playButton = media && media.querySelector('#cover-play');
        var link = document.querySelector('#cover .cover-link');
        var dialog = document.querySelector('#cover-art');
        var fullscreen = dialog && dialog.querySelector('.cover-fullscreen');
        var buttons;
        var index;

        if (!media) {
            current = null;
            return;
        }

        current = {
            media: media,
            frame: null,
            playing: null,
            dialog: dialog,
            screen: dialog && dialog.querySelector('article'),
            fullscreen: fullscreen
        };

        if (fullscreen) {
            fullscreen.addEventListener('click', toggleFullscreen);
        }

        // Artwork-only covers (remix kits, albums) have no play button, but
        // still need the fullscreen control to work.
        if (!playButton) {
            return;
        }

        playButton.addEventListener('click', function () {
            var restoreFocus;

            if (window.CoverAudio && window.CoverAudio.active()) {
                window.CoverAudio.toggle();

                return;
            }

            restoreFocus = document.activeElement === playButton ? playButton : null;
            play(media.getAttribute('data-default') || 'module', restoreFocus);
        });

        buttons = document.querySelectorAll('.cover-sources [data-source]');

        for (index = 0; index < buttons.length; index += 1) {
            buttons[index].addEventListener('click', function () {
                play(this.getAttribute('data-source'));
            });
        }

        // Start buffering the SoundCloud player before it is needed.
        preloadOnIntent(link);
    }

    function preloadOnIntent(link) {
        if (link) {
            link.addEventListener('pointerenter', preloadSoundcloud);
            link.addEventListener('focus', preloadSoundcloud);
        }

        if (window.location.hash === '#cover-art') {
            preloadSoundcloud();
        }
    }

    function init() {
        initCover();
    }

    document.addEventListener('keydown', function (event) {
        // In full screen the browser handles Escape itself (exit full screen).
        if (fullscreenElement()) {
            return;
        }

        if (event.key === 'Escape' && window.location.hash === '#cover-art') {
            window.location.hash = '';
        }
    });

    document.addEventListener('fullscreenchange', updateFullscreenButton);
    document.addEventListener('webkitfullscreenchange', updateFullscreenButton);

    window.addEventListener('hashchange', function () {
        if (window.location.hash === '#cover-art') {
            preloadSoundcloud();
        } else {
            if (current && current.screen && fullscreenElement() === current.screen) {
                exitFullscreen();
            }

            stop();
        }
    });

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})(document);
