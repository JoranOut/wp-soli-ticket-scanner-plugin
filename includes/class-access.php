<?php

namespace Soli\TicketScanner;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Decides who may use the scanner of an event: which events have one,
 * what counts as a PIN, and the session token issued after a correct PIN.
 */
class Access {

	public const PIN_META       = '_soli_scanner_pin';
	public const TOKEN_LIFETIME = 12 * HOUR_IN_SECONDS;

	public const TOKEN_VALID   = 'valid';
	public const TOKEN_EXPIRED = 'expired';
	public const TOKEN_INVALID = 'invalid';

	/**
	 * The published event with this id, or null.
	 */
	public static function get_event( int $event_id ): ?\WP_Post {
		$event = get_post( $event_id );

		if ( ! $event || 'etn' !== $event->post_type || 'publish' !== $event->post_status ) {
			return null;
		}

		return $event;
	}

	public static function is_valid_pin( $pin ): bool {
		return is_string( $pin ) && 1 === preg_match( '/^[0-9]{4,8}$/', $pin );
	}

	/**
	 * Meta sanitiser: anything that is not a 4 to 8 digit PIN is stored as "no PIN".
	 */
	public static function sanitize_pin( $pin ): string {
		return self::is_valid_pin( $pin ) ? $pin : '';
	}

	/**
	 * The event's PIN, or '' when the scanner is not enabled for it.
	 * Values stored before the sanitiser existed are checked here as well.
	 */
	public static function get_pin( int $event_id ): string {
		return self::sanitize_pin( get_post_meta( $event_id, self::PIN_META, true ) );
	}

	public static function pin_matches( int $event_id, $pin ): bool {
		$stored = self::get_pin( $event_id );

		return '' !== $stored && is_string( $pin ) && hash_equals( $stored, $pin );
	}

	/**
	 * Token for one event, valid until it expires or the event's PIN changes.
	 */
	public static function issue_token( int $event_id ): string {
		$expires = time() + self::TOKEN_LIFETIME;

		return $expires . '.' . self::sign( $event_id, $expires, self::get_pin( $event_id ) );
	}

	/**
	 * @return string One of the TOKEN_* constants.
	 */
	public static function check_token( int $event_id, $token ): string {
		$pin = self::get_pin( $event_id );

		if ( '' === $pin || ! is_string( $token ) || 1 !== preg_match( '/^([0-9]{1,12})\.([0-9a-f]{64})$/', $token, $parts ) ) {
			return self::TOKEN_INVALID;
		}

		$expires = (int) $parts[1];

		if ( ! hash_equals( self::sign( $event_id, $expires, $pin ), $parts[2] ) ) {
			return self::TOKEN_INVALID;
		}

		return $expires > time() ? self::TOKEN_VALID : self::TOKEN_EXPIRED;
	}

	private static function sign( int $event_id, int $expires, string $pin ): string {
		$payload = implode( '|', array( 'soli_ticket_scanner', $event_id, $expires, hash( 'sha256', $pin ) ) );

		return hash_hmac( 'sha256', $payload, wp_salt( 'auth' ) );
	}
}
