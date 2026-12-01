(function () {
	'use strict';

	const config = window.soliScannerAdmin;
	if (!config) return;

	const SECTION_ID = 'soli-scanner-settings';
	let currentEventId = null;
	let saveTimeout = null;

	/**
	 * Extract event ID from the current URL hash.
	 * Eventin uses hash routing: #/events/edit/{id}/advanced
	 */
	function getEventIdFromHash() {
		const match = window.location.hash.match(/\/events\/edit\/(\d+)/);
		return match ? parseInt(match[1], 10) : null;
	}

	/**
	 * Check if we're on the advanced tab.
	 */
	function isAdvancedTab() {
		return window.location.hash.includes('/advanced');
	}

	/**
	 * Fetch the PIN and scanner URL of an event.
	 */
	async function getScannerSettings(eventId) {
		try {
			const response = await fetch(config.restUrl + eventId + '/pin', {
				headers: { 'X-WP-Nonce': config.nonce },
			});
			if (!response.ok) return null;
			return await response.json();
		} catch (e) {
			return null;
		}
	}

	function isValidPin(pin) {
		return /^[0-9]{4,8}$/.test(pin);
	}

	/**
	 * Save PIN value for an event (debounced). An empty PIN disables the scanner.
	 */
	function savePinValue(eventId, pin) {
		if (saveTimeout) clearTimeout(saveTimeout);

		saveTimeout = setTimeout(async () => {
			try {
				const response = await fetch(config.restUrl + eventId + '/pin', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						'X-WP-Nonce': config.nonce,
					},
					body: JSON.stringify({ pin: pin }),
				});

				showSaveStatus(response.ok ? 'Saved' : 'Error saving', response.ok);
			} catch (e) {
				showSaveStatus('Error saving', false);
			}
		}, 500);
	}

	/**
	 * Show a brief save status message.
	 */
	function showSaveStatus(message, ok) {
		const status = document.getElementById('soli-scanner-save-status');
		if (!status) return;
		status.textContent = message;
		status.style.color = ok ? '#059669' : '#dc2626';
		status.style.opacity = '1';
		setTimeout(() => {
			status.style.opacity = '0';
		}, 2000);
	}

	/**
	 * Generate a random 6-digit PIN.
	 */
	function generatePin() {
		const range = 1000000;
		// Values above the largest multiple of the range would skew the result.
		const limit = Math.floor(0x100000000 / range) * range;
		const buffer = new Uint32Array(1);
		do {
			window.crypto.getRandomValues(buffer);
		} while (buffer[0] >= limit);

		return String(buffer[0] % range).padStart(6, '0');
	}

	function el(tag, cssText, props) {
		const node = document.createElement(tag);
		if (cssText) node.style.cssText = cssText;
		Object.assign(node, props || {});
		return node;
	}

	const LABEL_STYLE = 'display: block; margin-bottom: 4px; font-size: 13px; font-weight: 500; color: #374151;';
	const BUTTON_STYLE = 'padding: 8px 16px; border: 1px solid #d1d5db; border-radius: 6px; background: #fff; cursor: pointer; font-size: 13px; white-space: nowrap;';

	/**
	 * Create the scanner settings section. Values from the server are only ever
	 * assigned to .value or .textContent, never parsed as HTML.
	 */
	function createScannerSection(scannerUrl, pinValue) {
		const pinEnabled = pinValue.length > 0;

		const section = el('div', 'margin-top: 24px; padding: 20px; background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px;', { id: SECTION_ID });

		section.appendChild(el('h3', 'margin: 0 0 16px; font-size: 14px; font-weight: 600; text-transform: uppercase; color: #6b7280; letter-spacing: 0.05em;', { textContent: 'Ticket Scanner' }));

		const urlBlock = el('div', 'margin-bottom: 16px;');
		urlBlock.appendChild(el('label', LABEL_STYLE, { textContent: 'Scanner URL', htmlFor: 'soli-scanner-url' }));
		const urlRow = el('div', 'display: flex; gap: 8px;');
		urlRow.appendChild(el('input', 'flex: 1; padding: 8px 12px; border: 1px solid #d1d5db; border-radius: 6px; background: #fff; font-size: 13px; color: #6b7280; cursor: default;', {
			type: 'text', id: 'soli-scanner-url', value: scannerUrl, readOnly: true,
		}));
		urlRow.appendChild(el('button', BUTTON_STYLE, { type: 'button', id: 'soli-scanner-copy-url', textContent: 'Copy' }));
		urlBlock.appendChild(urlRow);
		section.appendChild(urlBlock);

		const toggleBlock = el('div', 'margin-bottom: 12px;');
		const toggleLabel = el('label', 'display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 500; color: #374151; cursor: pointer;');
		toggleLabel.appendChild(el('input', 'width: 16px; height: 16px;', { type: 'checkbox', id: 'soli-scanner-pin-toggle', checked: pinEnabled }));
		toggleLabel.appendChild(document.createTextNode('Enable scanner (PIN required)'));
		toggleBlock.appendChild(toggleLabel);
		section.appendChild(toggleBlock);

		const pinFields = el('div', 'margin-bottom: 8px;', { id: 'soli-scanner-pin-fields' });
		pinFields.style.display = pinEnabled ? 'block' : 'none';
		pinFields.appendChild(el('label', LABEL_STYLE, { textContent: 'PIN code (4 to 8 digits)', htmlFor: 'soli-scanner-pin-input' }));
		const pinRow = el('div', 'display: flex; gap: 8px;');
		pinRow.appendChild(el('input', 'width: 140px; padding: 8px 12px; border: 1px solid #d1d5db; border-radius: 6px; font-size: 16px; letter-spacing: 0.3em; text-align: center;', {
			type: 'text', id: 'soli-scanner-pin-input', value: pinValue, maxLength: 8, pattern: '[0-9]{4,8}', inputMode: 'numeric', autocomplete: 'off',
		}));
		pinRow.appendChild(el('button', BUTTON_STYLE, { type: 'button', id: 'soli-scanner-generate-pin', textContent: 'Generate' }));
		pinFields.appendChild(pinRow);
		section.appendChild(pinFields);

		section.appendChild(el('span', 'font-size: 12px; color: #059669; opacity: 0; transition: opacity 0.3s;', { id: 'soli-scanner-save-status' }));

		return section;
	}

	/**
	 * Attach event listeners to the scanner section.
	 */
	function attachListeners(eventId) {
		const copyBtn = document.getElementById('soli-scanner-copy-url');
		const urlInput = document.getElementById('soli-scanner-url');
		const pinToggle = document.getElementById('soli-scanner-pin-toggle');
		const pinFields = document.getElementById('soli-scanner-pin-fields');
		const pinInput = document.getElementById('soli-scanner-pin-input');
		const generateBtn = document.getElementById('soli-scanner-generate-pin');

		copyBtn.addEventListener('click', () => {
			navigator.clipboard.writeText(urlInput.value).then(() => {
				copyBtn.textContent = 'Copied!';
				setTimeout(() => { copyBtn.textContent = 'Copy'; }, 2000);
			});
		});

		pinToggle.addEventListener('change', () => {
			if (pinToggle.checked) {
				const pin = generatePin();
				pinInput.value = pin;
				pinFields.style.display = 'block';
				savePinValue(eventId, pin);
			} else {
				pinInput.value = '';
				pinFields.style.display = 'none';
				savePinValue(eventId, '');
			}
		});

		pinInput.addEventListener('input', () => {
			pinInput.value = pinInput.value.replace(/[^0-9]/g, '');
			if (isValidPin(pinInput.value)) {
				savePinValue(eventId, pinInput.value);
			}
		});

		generateBtn.addEventListener('click', () => {
			const pin = generatePin();
			pinInput.value = pin;
			savePinValue(eventId, pin);
		});
	}

	/**
	 * Inject the scanner section into the Eventin advanced tab.
	 */
	async function injectScannerFields() {
		const eventId = getEventIdFromHash();
		if (!eventId || !isAdvancedTab()) return;

		// Don't re-inject if already present for this event
		if (currentEventId === eventId && document.getElementById(SECTION_ID)) return;

		// Remove existing section if switching events
		const existing = document.getElementById(SECTION_ID);
		if (existing) existing.remove();

		currentEventId = eventId;

		// Find a container in the advanced tab to append to
		// Eventin's advanced tab typically has form fields in a container
		const advancedContainer = findAdvancedTabContainer();
		if (!advancedContainer) return;

		const settings = await getScannerSettings(eventId);
		if (!settings) return;

		// Another injection may have finished while this one was waiting.
		if (document.getElementById(SECTION_ID)) return;

		const section = createScannerSection(String(settings.scanner_url || ''), String(settings.pin || ''));

		advancedContainer.appendChild(section);
		attachListeners(eventId);
	}

	/**
	 * Find the advanced tab's content container.
	 */
	function findAdvancedTabContainer() {
		// Try common Eventin advanced tab selectors
		// The advanced tab content is typically rendered inside the main content area
		const selectors = [
			'.etn-event-advanced-tab',
			'.etn-advanced-content',
			'[class*="advanced"]',
			'.etn-event-form',
		];

		for (const selector of selectors) {
			const el = document.querySelector(selector);
			if (el) return el;
		}

		// Fallback: find the main content area of the Eventin admin page
		const mainContent = document.querySelector('#eventin-admin-app .etn-editor-content') ||
			document.querySelector('#eventin-admin-app [class*="content"]') ||
			document.querySelector('.etn-dashboard-body') ||
			document.querySelector('#eventin-admin-app');

		return mainContent;
	}

	/**
	 * Remove the scanner section when leaving the advanced tab.
	 */
	function cleanupIfNeeded() {
		if (!isAdvancedTab() || getEventIdFromHash() !== currentEventId) {
			const existing = document.getElementById(SECTION_ID);
			if (existing) {
				existing.remove();
				currentEventId = null;
			}
		}
	}

	// ─── Initialization ───

	// Watch for hash changes (SPA navigation)
	window.addEventListener('hashchange', () => {
		cleanupIfNeeded();
		setTimeout(injectScannerFields, 500);
	});

	// Watch for DOM changes with MutationObserver
	const observer = new MutationObserver(() => {
		if (isAdvancedTab() && !document.getElementById(SECTION_ID)) {
			injectScannerFields();
		}
	});

	// Start observing when the Eventin admin app is available
	function startObserving() {
		const app = document.querySelector('#eventin-admin-app') || document.body;
		observer.observe(app, { childList: true, subtree: true });

		// Initial injection attempt
		if (isAdvancedTab()) {
			setTimeout(injectScannerFields, 500);
		}
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', startObserving);
	} else {
		startObserving();
	}
})();
