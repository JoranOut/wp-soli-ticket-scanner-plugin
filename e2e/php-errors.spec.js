/**
 * Asserts the surfaces this plugin renders emit no PHP diagnostics.
 *
 * `WP_DEBUG` and `WP_DEBUG_DISPLAY` are enabled for the tests environment in
 * `.wp-env.json`, so diagnostics are printed into the response. `debug-mode.spec.js`
 * proves that is still true; `permalinks.spec.js` proves the routes below are
 * actually served by WordPress rather than 404ing at Apache. Without both, the
 * assertions here pass without testing anything.
 *
 * Fatals and parse errors are never acceptable, wherever they come from. Softer
 * diagnostics are scoped to this plugin's own files (see `helpers.js`) so that
 * an unrelated core deprecation or a warning from the Eventin stub mu-plugin
 * cannot turn CI red.
 */

const { expect } = require( '@playwright/test' );
const {
	test,
	createFixture,
	tokenFor,
	API,
	expectNoPhpDiagnostics,
	expectNoPhpDiagnosticsInBody,
	eventIdBySlug,
	ADMIN_STORAGE_STATE,
} = require( './helpers' );

test.describe( 'the public scanner renders without PHP errors', () => {
	// Deliberately not logged in. This plugin's whole point is a public,
	// PIN-protected scanner with no WordPress login, so the diagnostics have to
	// be asserted against exactly that: an anonymous visitor. Logging in would
	// exercise a code path real users never hit.

	test( 'on an event with no PIN', async ( { page } ) => {
		await page.goto( '/scanner/test-concert/' );

		// Assert the template really rendered before asserting on its absence
		// of errors — an empty or redirected document would pass vacuously.
		await expect( page.locator( '#scanner-disabled' ) ).toBeVisible( {
			timeout: 10000,
		} );
		await expectNoPhpDiagnostics( page );
	} );

	test( 'on a PIN-protected event', async ( { page } ) => {
		await page.goto( '/scanner/test-gala/' );

		await expect( page.locator( '#pin-screen' ) ).toBeVisible( {
			timeout: 10000,
		} );
		await expectNoPhpDiagnostics( page );
	} );

	test( 'after a successful PIN verification', async ( { page } ) => {
		await page.goto( '/scanner/test-gala/' );
		await expect( page.locator( '#pin-screen' ) ).toBeVisible( {
			timeout: 10000,
		} );

		await page.locator( '#pin-input' ).fill( '1234' );
		await page.locator( '#pin-submit' ).click();

		await expect( page.locator( '#scanner-screen' ) ).toBeVisible( {
			timeout: 10000,
		} );

		// The verify-pin round trip runs Rest_API + Rate_Limiter server-side.
		// Diagnostics from those land in the JSON response rather than the
		// document, so check the document has not been polluted either way.
		await expectNoPhpDiagnostics( page );
	} );

	test( 'on the WordPress 404 the scanner route falls back to', async ( {
		page,
	} ) => {
		// Rewrite::handle_scanner_request() sets the 404 itself and includes the
		// theme's 404 template, which is a distinct PHP path from the happy one.
		await page.goto( '/scanner/non-existent-event/' );
		await expectNoPhpDiagnostics( page );
	} );
} );

test.describe( 'the REST routes respond without PHP errors', () => {
	test( 'GET /event-info for a seeded event', async ( { request } ) => {
		const eventId = await eventIdBySlug( request, 'test-concert' );
		const response = await request.get(
			`/wp-json/soli_ticket_scanner/v1/event-info/${ eventId }`
		);

		expect( response.status() ).toBe( 200 );
		await expectNoPhpDiagnosticsInBody( response, 'GET /event-info' );
	} );

	test( 'GET /event-info for a missing event', async ( { request } ) => {
		const response = await request.get(
			'/wp-json/soli_ticket_scanner/v1/event-info/999999'
		);

		expect( response.status() ).toBe( 404 );
		// A WordPress REST 404 carries a JSON error code. An Apache 404 does
		// not, and would make this assertion meaningless.
		const body = await response.json();
		expect( body.code ).toBeTruthy();
		await expectNoPhpDiagnosticsInBody(
			response,
			'GET /event-info (missing event)'
		);
	} );

	test( 'POST /verify-pin with an incorrect PIN', async ( { request, admin } ) => {
		// An event of its own: failed PINs are counted per event.
		const { event_id: eventId } = await createFixture( admin, { pin: '246810' } );
		const response = await request.post(
			'/wp-json/soli_ticket_scanner/v1/verify-pin',
			{ data: { event_id: eventId, pin: '000000' } }
		);

		expect( response.status() ).toBe( 403 );
		await expectNoPhpDiagnosticsInBody(
			response,
			'POST /verify-pin (incorrect)'
		);
	} );

	test( 'POST /verify-pin with the correct PIN', async ( { request } ) => {
		const eventId = await eventIdBySlug( request, 'test-gala' );
		const response = await request.post(
			'/wp-json/soli_ticket_scanner/v1/verify-pin',
			{ data: { event_id: eventId, pin: '1234' } }
		);

		expect( response.status() ).toBe( 200 );
		await expectNoPhpDiagnosticsInBody(
			response,
			'POST /verify-pin (correct)'
		);
	} );
} );

test.describe( 'the ticket routes respond without PHP errors', () => {
	test( 'POST /lookup and /checkin, with and without a valid token', async ( {
		request,
		admin,
	} ) => {
		const { event_id: eventId, attendees } = await createFixture( admin, {
			pin: '246810',
			attendees: [ { etn_name: 'Jan', etn_unique_ticket_id: 'T-1' } ],
		} );
		const token = await tokenFor( request, eventId, '246810' );
		const data = { event_id: eventId, attendee_id: attendees[ 0 ], ticket_id: 'T-1' };

		for ( const route of [ 'lookup', 'checkin' ] ) {
			const refused = await request.post( `${ API }/${ route }`, { data } );
			expect( refused.status() ).toBe( 401 );
			await expectNoPhpDiagnosticsInBody( refused, `POST /${ route } (no token)` );

			const accepted = await request.post( `${ API }/${ route }`, {
				data: { ...data, token },
			} );
			expect( accepted.status() ).toBe( 200 );
			await expectNoPhpDiagnosticsInBody( accepted, `POST /${ route }` );
		}
	} );

	test( 'the PIN route for the event editor', async ( { admin } ) => {
		const { event_id: eventId } = await createFixture( admin, {} );
		const route = `${ API }/events/${ eventId }/pin`;

		const saved = await admin.post( route, { data: { pin: '246810' } } );
		expect( saved.status() ).toBe( 200 );
		await expectNoPhpDiagnosticsInBody( saved, 'POST /events/{id}/pin' );

		const read = await admin.get( route );
		expect( read.status() ).toBe( 200 );
		await expectNoPhpDiagnosticsInBody( read, 'GET /events/{id}/pin' );
	} );
} );

test.describe( 'the admin surface renders without PHP errors', () => {
	// Reuse the single admin session from auth.setup.js: concurrent logins as
	// the same user race on session_tokens meta and the loser gets bounced to
	// wp-login.php. See helpers.js.
	test.use( { storageState: ADMIN_STORAGE_STATE } );

	test( 'in the event list table', async ( { page } ) => {
		await page.goto( '/wp-admin/edit.php?post_type=etn' );
		await expectNoPhpDiagnostics( page );
	} );

	test( 'in the editor where Admin_Fields registers the PIN field', async ( {
		page,
	} ) => {
		const eventId = await eventIdBySlug( page.request, 'test-gala' );
		await page.goto( `/wp-admin/post.php?post=${ eventId }&action=edit` );
		await expectNoPhpDiagnostics( page );
	} );

	test( 'on the plugins screen where the updater loads', async ( {
		page,
	} ) => {
		await page.goto( '/wp-admin/plugins.php' );
		await expectNoPhpDiagnostics( page );
	} );
} );
