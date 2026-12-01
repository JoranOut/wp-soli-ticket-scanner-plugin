<?php
/**
 * Plugin Name: Soli Eventin Pro Stub (e2e only)
 * Description: Stands in for the one Eventin Pro method the scanner calls to check a ticket in.
 *
 * This is an assumption about Eventin Pro, not a copy of it: it returns the
 * update_status values the plugin's Validator documents (0 invalid, 1 warning,
 * 2 checked in). Never shipped: e2e/** is excluded from the release zip.
 *
 * @package Soli\TicketScanner
 */

namespace Etn_Pro\Core\Attendee;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

if ( ! class_exists( __NAMESPACE__ . '\Hooks' ) ) {
	class Hooks {

		public static function instance(): self {
			return new self();
		}

		public function check_ticket_id( $attendee_id, $ticket_id, $event_id ): array {
			if ( get_post_meta( $attendee_id, 'etn_unique_ticket_id', true ) !== $ticket_id ) {
				return array(
					'update_status' => 0,
					'msg'           => 'Invalid ticket',
				);
			}

			if ( 'used' === get_post_meta( $attendee_id, 'etn_attendeee_ticket_status', true ) ) {
				return array(
					'update_status' => 1,
					'msg'           => 'Ticket already used',
				);
			}

			update_post_meta( $attendee_id, 'etn_attendeee_ticket_status', 'used' );

			return array(
				'update_status' => 2,
				'msg'           => 'Ticket is valid',
			);
		}
	}
}
