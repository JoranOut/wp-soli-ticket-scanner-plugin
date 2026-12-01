/**
 * The PIN is the only thing between an anonymous visitor and attendee data.
 * Each test here failed against the code before the hardening it covers.
 *
 * Every test arranges an event of its own (see createFixture in helpers.js),
 * because the rate limiter counts per event.
 */

const { expect } = require( '@playwright/test' );
const {
	test,
	API,
	ADMIN_STORAGE_STATE,
	createFixture,
	tokenFor,
	fakeQrScanner,
} = require( './helpers' );

const PIN = '739152';
const ATTENDEE = {
	etn_name: 'Jan',
	etn_last_name: 'de Vries',
	etn_email: 'jan@example.com',
	ticket_name: 'Regular',
	etn_unique_ticket_id: 'TICKET-SECRET-001',
};

const verifyPin = ( request, eventId, pin, headers = {} ) =>
	request.post( `${ API }/verify-pin`, {
		data: { event_id: eventId, pin },
		headers,
	} );

test.describe( 'PIN guessing is throttled on every endpoint', () => {
	test( 'lookup and checkin do not accept a PIN, so they cannot confirm one', async ( {
		request,
		admin,
	} ) => {
		const { event_id: eventId, attendees } = await createFixture( admin, {
			pin: PIN,
			attendees: [ ATTENDEE ],
		} );

		for ( const route of [ 'lookup', 'checkin' ] ) {
			const response = await request.post( `${ API }/${ route }`, {
				data: {
					event_id: eventId,
					attendee_id: attendees[ 0 ],
					ticket_id: ATTENDEE.etn_unique_ticket_id,
					pin: PIN,
				},
			} );
			expect( response.status(), route ).toBe( 401 );
			expect( ( await response.json() ).attendee ).toBeNull();
		}
	} );

	test( 'failed token checks count towards the lockout', async ( { request, admin } ) => {
		const { event_id: eventId } = await createFixture( admin, { pin: PIN } );

		for ( let i = 0; i < 5; i++ ) {
			const response = await request.post( `${ API }/lookup`, {
				data: {
					event_id: eventId,
					attendee_id: 1,
					ticket_id: 'x',
					token: `9999999999.${ String( i ).repeat( 64 ) }`,
				},
			} );
			expect( response.status() ).toBe( 401 );
		}

		expect( ( await verifyPin( request, eventId, PIN ) ).status() ).toBe( 429 );
	} );

	test( 'a forged X-Forwarded-For does not reset the count', async ( { request, admin } ) => {
		const { event_id: eventId } = await createFixture( admin, { pin: PIN } );

		// The wp-env Apache runs mod_remoteip, which would turn a plain forged
		// address into REMOTE_ADDR. An unparsable last hop makes it leave
		// REMOTE_ADDR alone and pass the header on, so PHP sees the forgery.
		const forged = ( n ) => ( { 'X-Forwarded-For': `203.0.113.${ n }, unknown` } );

		for ( let i = 0; i < 5; i++ ) {
			const response = await verifyPin( request, eventId, '000000', forged( i + 1 ) );
			expect( response.status() ).toBe( 403 );
		}

		const response = await verifyPin( request, eventId, PIN, forged( 99 ) );
		expect( response.status() ).toBe( 429 );
	} );

	test( 'the event locks even when every attempt comes from another address', async ( {
		request,
		admin,
	} ) => {
		const { event_id: eventId } = await createFixture( admin, { pin: PIN } );

		// The e2e mu-plugin trusts the proxy header for requests that carry
		// this marker, which is what lets one machine play twenty clients.
		const from = ( n ) => ( {
			'X-Soli-E2E-Trust-Proxy': '1',
			'X-Forwarded-For': `198.51.100.${ n }`,
		} );

		for ( let i = 1; i <= 20; i++ ) {
			const response = await verifyPin( request, eventId, '000000', from( i ) );
			expect( response.status(), `attempt ${ i }` ).toBe( 403 );
		}

		expect( ( await verifyPin( request, eventId, PIN, from( 200 ) ) ).status() ).toBe( 429 );
	} );

	test( 'parallel guesses cannot outrun the counter', async ( { request, admin } ) => {
		const { event_id: eventId } = await createFixture( admin, { pin: PIN } );

		const responses = await Promise.all(
			Array.from( { length: 15 }, () => verifyPin( request, eventId, '000000' ) )
		);
		const compared = responses.filter( ( r ) => r.status() === 403 ).length;

		expect( compared ).toBeLessThanOrEqual( 5 );
		expect( responses.filter( ( r ) => r.status() === 429 ).length ).toBe( 15 - compared );
	} );

	test( 'a correct PIN does not use up an attempt', async ( { request, admin } ) => {
		const { event_id: eventId } = await createFixture( admin, { pin: PIN } );

		for ( let i = 0; i < 8; i++ ) {
			expect( ( await verifyPin( request, eventId, PIN ) ).status() ).toBe( 200 );
		}
	} );
} );

test.describe( 'the PIN is not readable or writable outside its own route', () => {
	test( 'core REST does not return the PIN to an anonymous caller', async ( {
		request,
		admin,
	} ) => {
		const { event_id: eventId } = await createFixture( admin, { pin: '73915286' } );

		const response = await request.get( `/wp-json/wp/v2/etn/${ eventId }` );
		expect( response.status() ).toBe( 200 );

		const body = await response.text();
		expect( body ).not.toContain( '_soli_scanner_pin' );
		expect( body ).not.toContain( '73915286' );
	} );

	test( 'the PIN route requires a user who can edit the event', async ( { request, admin } ) => {
		const { event_id: eventId } = await createFixture( admin, { pin: PIN } );

		expect( ( await request.get( `${ API }/events/${ eventId }/pin` ) ).status() ).toBe( 401 );
		expect(
			( await request.post( `${ API }/events/${ eventId }/pin`, { data: { pin: '111111' } } ) ).status()
		).toBe( 401 );

		const asAdmin = await admin.get( `${ API }/events/${ eventId }/pin` );
		expect( asAdmin.status() ).toBe( 200 );
		expect( ( await asAdmin.json() ).pin ).toBe( PIN );
	} );

	test( 'only 4 to 8 digits are accepted as a PIN', async ( { admin } ) => {
		const { event_id: eventId } = await createFixture( admin, { pin: PIN } );
		const save = ( pin ) => admin.post( `${ API }/events/${ eventId }/pin`, { data: { pin } } );

		for ( const bad of [ '0', '123', '123456789', '12a4', ' 1234', '"><img src=x onerror=alert(1)>' ] ) {
			expect( ( await save( bad ) ).status(), bad ).toBe( 400 );
		}
		expect( ( await ( await admin.get( `${ API }/events/${ eventId }/pin` ) ).json() ).pin ).toBe( PIN );

		for ( const good of [ '0000', '123456', '12345678' ] ) {
			const response = await save( good );
			expect( response.status(), good ).toBe( 200 );
			expect( ( await response.json() ).pin ).toBe( good );
		}
	} );
} );

test.describe( 'attendee data is only returned for a ticket that matches', () => {
	test( 'checkin with a wrong ticket id returns no attendee', async ( { request, admin } ) => {
		const { event_id: eventId, attendees } = await createFixture( admin, {
			pin: PIN,
			attendees: [ ATTENDEE ],
		} );
		const token = await tokenFor( request, eventId, PIN );

		const response = await request.post( `${ API }/checkin`, {
			data: { event_id: eventId, attendee_id: attendees[ 0 ], ticket_id: 'guess', token },
		} );

		expect( response.status() ).toBe( 400 );
		const body = await response.text();
		expect( JSON.parse( body ).attendee ).toBeNull();
		expect( body ).not.toContain( 'Vries' );
		expect( body ).not.toContain( 'jan@example.com' );
	} );

	test( 'a matching ticket returns name and ticket type, never the e-mail address', async ( {
		request,
		admin,
	} ) => {
		const { event_id: eventId, attendees } = await createFixture( admin, {
			pin: PIN,
			attendees: [ ATTENDEE ],
		} );
		const token = await tokenFor( request, eventId, PIN );
		const data = {
			event_id: eventId,
			attendee_id: attendees[ 0 ],
			ticket_id: ATTENDEE.etn_unique_ticket_id,
			token,
		};

		const lookup = await request.post( `${ API }/lookup`, { data } );
		expect( lookup.status() ).toBe( 200 );
		expect( await lookup.json() ).toEqual( {
			status: 'valid',
			message: 'Ticket is valid',
			attendee: { name: 'Jan de Vries', ticket_type: 'Regular' },
		} );

		const checkin = await request.post( `${ API }/checkin`, { data } );
		expect( ( await checkin.json() ).status ).toBe( 'success' );
		expect( await checkin.text() ).not.toContain( 'jan@example.com' );

		const again = await request.post( `${ API }/checkin`, { data } );
		expect( ( await again.json() ).status ).toBe( 'warning' );
	} );

	test( 'an attendee without a stored ticket id cannot be matched with an empty one', async ( {
		request,
		admin,
	} ) => {
		const { event_id: eventId, attendees } = await createFixture( admin, {
			pin: PIN,
			attendees: [ { etn_name: 'Piet', etn_last_name: 'Bakker' } ],
		} );
		const token = await tokenFor( request, eventId, PIN );

		const response = await request.post( `${ API }/lookup`, {
			data: { event_id: eventId, attendee_id: attendees[ 0 ], ticket_id: '', token },
		} );
		expect( response.status() ).toBe( 400 );
		expect( await response.text() ).not.toContain( 'Bakker' );
	} );
} );

test.describe( 'an event without a PIN has no scanner', () => {
	for ( const [ label, data ] of [
		[ 'no PIN', {} ],
		[ 'a stored value of "0"', { raw_pin: '0' } ],
		[ 'a stored value that is not a PIN', { raw_pin: 'abc' } ],
	] ) {
		test( `with ${ label }`, async ( { page, request, admin } ) => {
			const { event_id: eventId, slug, attendees } = await createFixture( admin, {
				...data,
				attendees: [ ATTENDEE ],
			} );

			const response = await page.goto( `/scanner/${ slug }/` );
			expect( response.status() ).toBe( 403 );
			await expect( page.locator( '#scanner-disabled' ) ).toContainText(
				'The scanner is not enabled for this event.'
			);
			await expect( page.locator( '#scanner-app' ) ).toHaveCount( 0 );

			for ( const pin of [ '', '0', 'abc' ] ) {
				expect( ( await verifyPin( request, eventId, pin ) ).status(), `pin "${ pin }"` ).toBe( 403 );
			}

			for ( const route of [ 'lookup', 'checkin' ] ) {
				const refused = await request.post( `${ API }/${ route }`, {
					data: {
						event_id: eventId,
						attendee_id: attendees[ 0 ],
						ticket_id: ATTENDEE.etn_unique_ticket_id,
					},
				} );
				expect( refused.status(), route ).toBe( 403 );
				expect( await refused.text() ).not.toContain( 'Vries' );
			}

			const info = await request.get( `${ API }/event-info/${ eventId }` );
			expect( ( await info.json() ).scanner_enabled ).toBe( false );
		} );
	}
} );

test.describe( 'the session token', () => {
	test( 'is bound to its event, its expiry and the current PIN', async ( { request, admin } ) => {
		const first = await createFixture( admin, { pin: PIN, attendees: [ ATTENDEE ] } );
		const second = await createFixture( admin, { pin: PIN, attendees: [ ATTENDEE ] } );
		const token = await tokenFor( request, first.event_id, PIN );

		const lookup = ( fixture, withToken ) =>
			request.post( `${ API }/lookup`, {
				data: {
					event_id: fixture.event_id,
					attendee_id: fixture.attendees[ 0 ],
					ticket_id: ATTENDEE.etn_unique_ticket_id,
					token: withToken,
				},
			} );

		expect( ( await lookup( first, token ) ).status() ).toBe( 200 );
		expect( ( await lookup( second, token ) ).status(), 'other event' ).toBe( 401 );

		const [ expires, signature ] = token.split( '.' );
		expect( Number( expires ) - Date.now() / 1000 ).toBeGreaterThan( 11 * 3600 );
		expect( Number( expires ) - Date.now() / 1000 ).toBeLessThan( 13 * 3600 );
		expect(
			( await lookup( first, `${ Number( expires ) + 3600 }.${ signature }` ) ).status(),
			'extended expiry'
		).toBe( 401 );

		const changed = await admin.post( `${ API }/events/${ first.event_id }/pin`, {
			data: { pin: '864209' },
		} );
		expect( changed.status() ).toBe( 200 );
		expect( ( await lookup( first, token ) ).status(), 'after PIN change' ).toBe( 401 );
	} );

	test( 'replaces the PIN in the browser, and a rejected token brings the PIN screen back', async ( {
		page,
		admin,
	} ) => {
		const { slug, attendees } = await createFixture( admin, {
			pin: PIN,
			attendees: [ ATTENDEE ],
		} );
		const qr = `https://example.com/?attendee_id=${ attendees[ 0 ] }&ticket_id=${ ATTENDEE.etn_unique_ticket_id }`;

		await fakeQrScanner( page );
		await page.goto( `/scanner/${ slug }/` );

		const requests = [];
		page.on( 'request', ( r ) => {
			if ( r.url().includes( '/lookup' ) || r.url().includes( '/checkin' ) ) {
				requests.push( r.postDataJSON() );
			}
		} );

		await page.locator( '#pin-input' ).fill( PIN );
		await page.locator( '#pin-submit' ).click();
		await expect( page.locator( '#scanner-screen' ) ).toBeVisible();

		const stored = await page.evaluate( () => JSON.stringify( { ...sessionStorage } ) );
		expect( stored ).not.toContain( PIN );
		expect( stored ).toMatch( /soli_scanner_token_\d+":"\d+\.[0-9a-f]{64}"/ );

		await page.evaluate( ( data ) => window.__scan( data ), qr );
		await expect( page.locator( '#result-attendee-name' ) ).toHaveText( 'Jan de Vries (Regular)' );
		await page.locator( '#result-checkin' ).click();
		await expect( page.locator( '#scan-count' ) ).toHaveText( '1' );

		expect( requests ).toHaveLength( 2 );
		for ( const body of requests ) {
			expect( body.pin ).toBeUndefined();
			expect( body.token ).toMatch( /^\d+\.[0-9a-f]{64}$/ );
		}

		// A token the server no longer accepts, as after expiry or a PIN change.
		await page.evaluate( () => {
			const key = Object.keys( sessionStorage ).find( ( k ) => k.startsWith( 'soli_scanner_token_' ) );
			sessionStorage.setItem( key, '1.' + '0'.repeat( 64 ) );
		} );
		await page.reload();
		await expect( page.locator( '#scanner-screen' ) ).toBeVisible();

		await page.evaluate( ( data ) => window.__scan( data ), qr );
		await expect( page.locator( '#pin-screen' ) ).toBeVisible();
		await expect( page.locator( '#pin-error' ) ).toHaveText( 'Session expired. Enter the PIN again.' );
		expect( await page.evaluate( () => sessionStorage.length ) ).toBe( 0 );

		await page.locator( '#pin-input' ).fill( PIN );
		await page.locator( '#pin-submit' ).click();
		await expect( page.locator( '#scanner-screen' ) ).toBeVisible();
	} );
} );

test.describe( 'only published events are served', () => {
	for ( const status of [ 'draft', 'private' ] ) {
		test( `a ${ status } event has no scanner page and no event info`, async ( {
			page,
			request,
			admin,
		} ) => {
			const { event_id: eventId, slug } = await createFixture( admin, { pin: PIN, status } );

			const response = await page.goto( `/scanner/${ slug }/` );
			expect( response.status() ).toBe( 404 );
			expect( await page.content() ).not.toContain( `Fixture ${ slug }` );

			const info = await request.get( `${ API }/event-info/${ eventId }` );
			expect( info.status() ).toBe( 404 );
			expect( await info.text() ).not.toContain( `Fixture ${ slug }` );

			expect( ( await verifyPin( request, eventId, PIN ) ).status() ).toBe( 400 );
		} );
	}
} );

test.describe( 'the scanner page', () => {
	test( 'carries no REST nonce and is neither cached nor indexed', async ( { page, admin } ) => {
		const { slug } = await createFixture( admin, { pin: PIN } );

		const response = await page.goto( `/scanner/${ slug }/` );
		expect( response.status() ).toBe( 200 );

		const headers = response.headers();
		expect( headers[ 'cache-control' ] ).toContain( 'no-store' );
		expect( headers[ 'x-robots-tag' ] ).toContain( 'noindex' );
		await expect( page.locator( 'meta[name="robots"]' ) ).toHaveAttribute( 'content', /noindex/ );

		const html = await response.text();
		expect( html ).not.toContain( 'nonce' );
		expect( html ).toContain( 'soliTicketScanner' );
	} );
} );

test.describe( 'the PIN field in the event editor', () => {
	test.use( { storageState: ADMIN_STORAGE_STATE } );

	const editor = ( eventId ) => `/wp-admin/admin.php?page=eventin#/events/edit/${ eventId }/advanced`;

	test( 'shows a hostile stored value as text instead of running it', async ( { page, admin } ) => {
		const { event_id: eventId } = await createFixture( admin, { pin: PIN } );
		const payload = '"><img src=x onerror="window.__xss=1">';

		// The server no longer stores or returns such a value, so it is fed to
		// the script directly, in the shape of both the old and the new route.
		await page.route(
			( url ) => /\/(wp\/v2\/etn|soli_ticket_scanner\/v1\/events)\/\d+/.test( decodeURIComponent( url.href ) ),
			( route ) =>
				route.fulfill( {
					json: {
						pin: payload,
						scanner_url: payload,
						slug: payload,
						meta: { _soli_scanner_pin: payload },
					},
				} )
		);

		await page.goto( editor( eventId ) );

		await expect( page.locator( '#soli-scanner-pin-input' ) ).toHaveValue( payload );
		await expect( page.locator( '#soli-scanner-url' ) ).toHaveValue( payload );
		await expect( page.locator( '#soli-scanner-settings img' ) ).toHaveCount( 0 );
		expect( await page.evaluate( () => window.__xss ) ).toBeUndefined();
	} );

	test( 'generates a 6-digit PIN and saves it through the PIN route', async ( { page, admin } ) => {
		const { event_id: eventId, slug } = await createFixture( admin, {} );

		await page.goto( editor( eventId ) );
		await expect( page.locator( '#soli-scanner-url' ) ).toHaveValue( new RegExp( `/scanner/${ slug }/$` ) );
		await expect( page.locator( '#soli-scanner-pin-toggle' ) ).not.toBeChecked();

		const readPin = async () =>
			( await ( await admin.get( `${ API }/events/${ eventId }/pin` ) ).json() ).pin;

		await page.locator( '#soli-scanner-pin-toggle' ).check();
		await expect( page.locator( '#soli-scanner-pin-input' ) ).toHaveValue( /^[0-9]{6}$/ );
		const generated = await page.locator( '#soli-scanner-pin-input' ).inputValue();
		await expect.poll( readPin ).toBe( generated );

		await page.locator( '#soli-scanner-pin-input' ).fill( '4321' );
		await expect.poll( readPin ).toBe( '4321' );

		await page.locator( '#soli-scanner-pin-toggle' ).uncheck();
		await expect.poll( readPin ).toBe( '' );
	} );
} );
