<?php

namespace Soli\TicketScanner;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Counts failed PIN and token checks per event, once per client address and
 * once for the event as a whole, so rotating addresses does not reset the count.
 * Counters are rows in the options table, incremented in a single SQL statement.
 */
class Rate_Limiter {

	public const MAX_PER_CLIENT = 5;
	public const MAX_PER_EVENT  = 20;
	public const WINDOW_SECONDS = 600;

	private const PREFIX = 'soli_scanner_rl_';

	private int $window;

	public function __construct() {
		$this->window = intdiv( time(), self::WINDOW_SECONDS );
	}

	/**
	 * Claim one PIN attempt before the PIN is compared, so parallel requests
	 * cannot all slip under the limit. Call release() when the PIN was right.
	 *
	 * @return bool False when the client or the event is over its limit.
	 */
	public function claim_attempt( int $event_id ): bool {
		$this->record_failure( $event_id );

		return ! $this->is_locked_out( $event_id, 1 );
	}

	public function release( int $event_id ): void {
		global $wpdb;

		foreach ( $this->keys( $event_id, $this->window ) as $key ) {
			$wpdb->query(
				$wpdb->prepare(
					"UPDATE {$wpdb->options} SET option_value = GREATEST( CAST( option_value AS SIGNED ) - 1, 0 ) WHERE option_name = %s",
					$key
				)
			);
		}
	}

	public function record_failure( int $event_id ): void {
		global $wpdb;

		foreach ( $this->keys( $event_id, $this->window ) as $key ) {
			$wpdb->query(
				$wpdb->prepare(
					"INSERT INTO {$wpdb->options} (option_name, option_value, autoload) VALUES (%s, '1', 'off')
					ON DUPLICATE KEY UPDATE option_value = CAST( option_value AS SIGNED ) + 1",
					$key
				)
			);
		}

		$this->delete_old_windows();
	}

	/**
	 * @param int $allowance Attempts already claimed by the current request.
	 */
	public function is_locked_out( int $event_id, int $allowance = 0 ): bool {
		list( $client, $event ) = $this->counts( $event_id );

		return $client - $allowance >= self::MAX_PER_CLIENT || $event - $allowance >= self::MAX_PER_EVENT;
	}

	/**
	 * Client and event counts over the current and the previous window, which
	 * keeps a burst across a window boundary from doubling the limit.
	 *
	 * @return int[] Client count, event count.
	 */
	private function counts( int $event_id ): array {
		global $wpdb;

		$current  = $this->keys( $event_id, $this->window );
		$previous = $this->keys( $event_id, $this->window - 1 );

		$rows = $wpdb->get_results(
			$wpdb->prepare(
				"SELECT option_name, option_value FROM {$wpdb->options} WHERE option_name IN (%s, %s, %s, %s)",
				$current['client'],
				$current['event'],
				$previous['client'],
				$previous['event']
			),
			OBJECT_K
		);

		$count = static function ( string $key ) use ( $rows ): int {
			return isset( $rows[ $key ] ) ? (int) $rows[ $key ]->option_value : 0;
		};

		return array(
			$count( $current['client'] ) + $count( $previous['client'] ),
			$count( $current['event'] ) + $count( $previous['event'] ),
		);
	}

	private function keys( int $event_id, int $window ): array {
		$base = self::PREFIX . $window . '_';

		return array(
			'client' => $base . md5( $this->get_client_ip() . '|' . $event_id ),
			'event'  => $base . 'event_' . $event_id,
		);
	}

	// Window numbers have a fixed width, so older windows sort lower as strings.
	private function delete_old_windows(): void {
		global $wpdb;

		$wpdb->query(
			$wpdb->prepare(
				"DELETE FROM {$wpdb->options} WHERE option_name LIKE %s AND option_name < %s",
				$wpdb->esc_like( self::PREFIX ) . '%',
				self::PREFIX . ( $this->window - 1 ) . '_'
			)
		);
	}

	/**
	 * REMOTE_ADDR, unless it is a proxy listed through the
	 * soli_ticket_scanner_trusted_proxies filter. Only then is X-Forwarded-For
	 * read, from the right, skipping other trusted proxies.
	 */
	private function get_client_ip(): string {
		$remote = sanitize_text_field( wp_unslash( $_SERVER['REMOTE_ADDR'] ?? '0.0.0.0' ) );

		$trusted = (array) apply_filters( 'soli_ticket_scanner_trusted_proxies', array() );

		if ( ! in_array( $remote, $trusted, true ) || empty( $_SERVER['HTTP_X_FORWARDED_FOR'] ) ) {
			return $remote;
		}

		$forwarded = array_map( 'trim', explode( ',', sanitize_text_field( wp_unslash( $_SERVER['HTTP_X_FORWARDED_FOR'] ) ) ) );

		foreach ( array_reverse( $forwarded ) as $ip ) {
			if ( filter_var( $ip, FILTER_VALIDATE_IP ) && ! in_array( $ip, $trusted, true ) ) {
				return $ip;
			}
		}

		return $remote;
	}
}
