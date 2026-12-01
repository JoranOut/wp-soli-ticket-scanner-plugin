(function () {
	'use strict';

	const config = window.soliTicketScanner;
	if (!config) return;

	// DOM elements
	const pinScreen = document.getElementById('pin-screen');
	const scannerScreen = document.getElementById('scanner-screen');
	const loadingScreen = document.getElementById('loading-screen');

	// PIN elements
	const pinInput = document.getElementById('pin-input');
	const pinSubmit = document.getElementById('pin-submit');
	const pinError = document.getElementById('pin-error');

	// Scanner elements
	const scannerVideo = document.getElementById('scanner-video');
	const scanOverlay = document.getElementById('scan-overlay');
	const cameraError = document.getElementById('camera-error');
	const scanCount = document.getElementById('scan-count');

	// Result elements
	const resultDisplay = document.getElementById('result-display');
	const resultCard = document.getElementById('result-card');
	const resultIcon = document.getElementById('result-icon');
	const resultMessage = document.getElementById('result-message');
	const resultAttendeeName = document.getElementById('result-attendee-name');
	const resultDismiss = document.getElementById('result-dismiss');
	const resultCheckin = document.getElementById('result-checkin');

	let qrScanner = null;
	let scannedCount = 0;
	let isProcessing = false;
	let autoResumeTimer = null;
	let currentTicketData = null;
	let pinScreenReady = false;

	const TOKEN_KEY = 'soli_scanner_token_' + config.event_id;
	let sessionToken = sessionStorage.getItem(TOKEN_KEY) || '';
	// Older versions kept the PIN itself here.
	sessionStorage.removeItem('soli_scanner_pin_' + config.event_id);

	const connectionError = config.i18n?.connection_error || 'Connection error. Please try again.';

	// Set QR scanner worker path for UMD build
	if (typeof QrScanner !== 'undefined' && config.worker_url) {
		QrScanner.WORKER_PATH = config.worker_url;
	}

	// ─── Screen management ───

	function showScreen(screen) {
		loadingScreen.classList.add('tw:hidden');
		pinScreen.classList.add('tw:hidden');
		scannerScreen.classList.add('tw:hidden');

		screen.classList.remove('tw:hidden');
	}

	// ─── PIN handling ───

	function initPinScreen(message) {
		showScreen(pinScreen);

		pinInput.value = '';
		pinError.textContent = message || '';
		pinError.classList.toggle('tw:hidden', !message);
		updatePinSubmitState();
		pinInput.focus();

		if (pinScreenReady) return;
		pinScreenReady = true;

		pinInput.addEventListener('input', function () {
			this.value = this.value.replace(/[^0-9]/g, '');
			updatePinSubmitState();
		});

		pinInput.addEventListener('keydown', function (e) {
			if (e.key === 'Enter') {
				e.preventDefault();
				if (!pinSubmit.disabled) {
					verifyPin();
				}
			}
		});

		pinSubmit.addEventListener('click', verifyPin);
	}

	function isCompletePin(pin) {
		return /^[0-9]{4,8}$/.test(pin);
	}

	function updatePinSubmitState() {
		pinSubmit.disabled = !isCompletePin(pinInput.value);
	}

	async function verifyPin() {
		const pin = pinInput.value;
		if (!isCompletePin(pin)) return;

		pinSubmit.disabled = true;
		pinSubmit.classList.add('tw:loading');
		pinError.classList.add('tw:hidden');

		try {
			const response = await fetch(config.api_base + '/verify-pin', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					event_id: config.event_id,
					pin: pin,
				}),
			});

			const data = await response.json();

			if (data.valid && data.token) {
				sessionToken = data.token;
				sessionStorage.setItem(TOKEN_KEY, sessionToken);
				pinInput.value = '';
				initScannerScreen();
			} else {
				pinError.textContent = data.message;
				pinError.classList.remove('tw:hidden');

				pinInput.value = '';
				pinInput.focus();
			}
		} catch (err) {
			pinError.textContent = connectionError;
			pinError.classList.remove('tw:hidden');
		} finally {
			pinSubmit.classList.remove('tw:loading');
			updatePinSubmitState();
		}
	}

	// The server answers 401 once the token has expired or the PIN was changed.
	function endSession() {
		sessionToken = '';
		sessionStorage.removeItem(TOKEN_KEY);

		if (autoResumeTimer) {
			clearTimeout(autoResumeTimer);
			autoResumeTimer = null;
		}
		if (qrScanner) {
			qrScanner.destroy();
			qrScanner = null;
		}

		resultDisplay.classList.add('tw:hidden');
		isProcessing = false;
		currentTicketData = null;

		initPinScreen(config.i18n?.session_expired || 'Session expired. Enter the PIN again.');
	}

	// ─── Scanner ───

	async function initScannerScreen() {
		showScreen(scannerScreen);

		try {
			qrScanner = new QrScanner(
				scannerVideo,
				result => handleScanResult(result.data),
				{
					returnDetailedScanResult: true,
					highlightScanRegion: false,
					highlightCodeOutline: false,
				}
			);

			await qrScanner.start();
			scanOverlay.classList.remove('tw:hidden');
			cameraError.classList.add('tw:hidden');
		} catch (err) {
			console.error('Camera error:', err);
			scanOverlay.classList.add('tw:hidden');
			cameraError.classList.remove('tw:hidden');
		}
	}

	function parseQrData(data) {
		// Eventin QR codes contain a URL with query params:
		// e.g., https://example.com/?etn_action=ticket_scanner&attendee_id=123&ticket_id=abc&event_id=456
		try {
			const url = new URL(data);
			const params = url.searchParams;

			const attendee_id = params.get('attendee_id');
			const ticket_id = params.get('ticket_id');
			const event_id = params.get('event_id');

			if (attendee_id && ticket_id) {
				return { attendee_id, ticket_id, event_id };
			}
		} catch (e) {
			// Not a URL, try other formats
		}

		// Try JSON format
		try {
			const parsed = JSON.parse(data);
			if (parsed.attendee_id && parsed.ticket_id) {
				return parsed;
			}
		} catch (e) {
			// Not JSON
		}

		return null;
	}

	async function handleScanResult(data) {
		if (isProcessing) return;

		const parsed = parseQrData(data);
		if (!parsed) return;

		isProcessing = true;
		currentTicketData = parsed;

		// Pause scanner during lookup
		if (qrScanner) {
			qrScanner.pause();
		}

		try {
			const response = await fetch(config.api_base + '/lookup', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					event_id: config.event_id,
					attendee_id: parseInt(parsed.attendee_id, 10),
					ticket_id: String(parsed.ticket_id),
					token: sessionToken,
				}),
			});

			if (response.status === 401) {
				endSession();
				return;
			}

			const result = await response.json();
			showLookupResult(result);
		} catch (err) {
			showResult({
				status: 'error',
				message: connectionError,
				attendee: null,
			});
		}
	}

	function showLookupResult(result) {
		// Clear any existing timer
		if (autoResumeTimer) {
			clearTimeout(autoResumeTimer);
			autoResumeTimer = null;
		}

		// Set card style based on status
		resultCard.className = 'tw:card tw:shadow-2xl';
		resultIcon.innerHTML = '';
		resultCheckin.classList.add('tw:hidden');

		switch (result.status) {
			case 'valid':
				// Ticket is valid and ready to check in — show Check in button
				resultCard.classList.add('tw:bg-info', 'tw:text-info-content');
				resultIcon.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" class="tw:w-8 tw:h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" /></svg>';
				resultCheckin.classList.remove('tw:hidden');
				resultCheckin.disabled = false;
				resultCheckin.textContent = config.i18n?.checkin || 'Check in';
				break;

			case 'warning':
				resultCard.classList.add('tw:bg-warning', 'tw:text-warning-content');
				resultIcon.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" class="tw:w-8 tw:h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" /></svg>';
				break;

			case 'error':
			default:
				resultCard.classList.add('tw:bg-error', 'tw:text-error-content');
				resultIcon.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" class="tw:w-8 tw:h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M6 18L18 6M6 6l12 12" /></svg>';
				break;
		}

		// Set result text
		resultMessage.textContent = result.message;

		if (result.attendee) {
			const name = result.attendee.name || '';
			const type = result.attendee.ticket_type || '';
			resultAttendeeName.textContent = type ? name + ' (' + type + ')' : name;
		} else {
			resultAttendeeName.textContent = '';
		}

		resultDisplay.classList.remove('tw:hidden');
	}

	function showResult(result) {
		// Clear any existing timer
		if (autoResumeTimer) {
			clearTimeout(autoResumeTimer);
			autoResumeTimer = null;
		}

		// Set card style based on status
		resultCard.className = 'tw:card tw:shadow-2xl';
		resultIcon.innerHTML = '';
		resultCheckin.classList.add('tw:hidden');

		switch (result.status) {
			case 'success':
				resultCard.classList.add('tw:bg-success', 'tw:text-success-content');
				resultIcon.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" class="tw:w-8 tw:h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7" /></svg>';
				scannedCount++;
				scanCount.textContent = scannedCount;
				break;

			case 'warning':
				resultCard.classList.add('tw:bg-warning', 'tw:text-warning-content');
				resultIcon.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" class="tw:w-8 tw:h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" /></svg>';
				break;

			case 'error':
			default:
				resultCard.classList.add('tw:bg-error', 'tw:text-error-content');
				resultIcon.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" class="tw:w-8 tw:h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M6 18L18 6M6 6l12 12" /></svg>';
				break;
		}

		// Set result text
		resultMessage.textContent = result.message;

		if (result.attendee) {
			const name = result.attendee.name || '';
			const type = result.attendee.ticket_type || '';
			resultAttendeeName.textContent = type ? name + ' (' + type + ')' : name;
		} else {
			resultAttendeeName.textContent = '';
		}

		resultDisplay.classList.remove('tw:hidden');

		// Auto-resume on success after 3 seconds
		if (result.status === 'success') {
			autoResumeTimer = setTimeout(dismissResult, 3000);
		}
	}

	async function doCheckin() {
		if (!currentTicketData) return;

		resultCheckin.disabled = true;
		resultCheckin.classList.add('tw:loading');

		try {
			const response = await fetch(config.api_base + '/checkin', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					event_id: config.event_id,
					attendee_id: parseInt(currentTicketData.attendee_id, 10),
					ticket_id: String(currentTicketData.ticket_id),
					token: sessionToken,
				}),
			});

			if (response.status === 401) {
				endSession();
				return;
			}

			const result = await response.json();
			showResult(result);
		} catch (err) {
			showResult({
				status: 'error',
				message: connectionError,
				attendee: null,
			});
		} finally {
			resultCheckin.classList.remove('tw:loading');
		}
	}

	function dismissResult() {
		if (autoResumeTimer) {
			clearTimeout(autoResumeTimer);
			autoResumeTimer = null;
		}

		resultDisplay.classList.add('tw:hidden');
		isProcessing = false;
		currentTicketData = null;

		if (qrScanner) {
			qrScanner.start();
		}
	}

	// ─── Init ───

	resultDismiss.addEventListener('click', dismissResult);
	resultCheckin.addEventListener('click', doCheckin);

	// A stored token is not checked up front: the first scan with a stale one
	// gets a 401 and brings the PIN screen back.
	if (sessionToken) {
		initScannerScreen();
	} else {
		initPinScreen();
	}
})();
