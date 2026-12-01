<?php
/**
 * Plugin Name: Soli Eventin Stub (e2e only)
 * Description: Registers the Eventin Pro post types the scanner integrates with, so the e2e suite can run without Eventin Pro installed.
 *
 * This file is mounted into wp-content/mu-plugins by wp-env (see the "mappings"
 * key in .wp-env.json). It is never shipped: e2e/** is excluded from the
 * release zip via .zipignore.
 *
 * Registration is guarded by post_type_exists() so that a real Eventin Pro
 * installation always wins.
 *
 * @package Soli\TicketScanner
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

add_action(
	'init',
	function () {
		if ( ! post_type_exists( 'etn' ) ) {
			register_post_type(
				'etn',
				array(
					'label'        => 'Events',
					'public'       => true,
					'show_ui'      => true,
					'show_in_rest' => true,
					'has_archive'  => false,
					'supports'     => array( 'title', 'editor', 'custom-fields' ),
					'rewrite'      => array( 'slug' => 'etn' ),
				)
			);
		}

		if ( ! post_type_exists( 'etn-attendee' ) ) {
			register_post_type(
				'etn-attendee',
				array(
					'label'        => 'Attendees',
					'public'       => true,
					'show_ui'      => true,
					'show_in_rest' => true,
					'has_archive'  => false,
					'supports'     => array( 'title', 'custom-fields' ),
					'rewrite'      => array( 'slug' => 'etn-attendee' ),
				)
			);
		}
	},
	5
);

// The page the plugin's admin script attaches to, with the container it looks for.
add_action(
	'admin_menu',
	function () {
		add_menu_page(
			'Eventin',
			'Eventin',
			'manage_options',
			'eventin',
			function () {
				echo '<div id="eventin-admin-app"><div class="etn-event-advanced-tab"></div></div>';
			}
		);
	}
);

// Lets a spec act as a client behind a trusted proxy, so it can vary its address.
add_filter(
	'soli_ticket_scanner_trusted_proxies',
	function ( $proxies ) {
		if ( ! empty( $_SERVER['HTTP_X_SOLI_E2E_TRUST_PROXY'] ) ) {
			$proxies[] = $_SERVER['REMOTE_ADDR'];
		}
		return $proxies;
	}
);

/**
 * POST /soli-e2e/v1/fixture creates an event of its own for one spec, so
 * rate-limit counters and PIN changes never leak between specs.
 *
 * Body: status, pin (through the meta API) or raw_pin (written straight to the
 * table, as a value stored by an older version would be), attendees[].
 */
add_action(
	'rest_api_init',
	function () {
		register_rest_route(
			'soli-e2e/v1',
			'/fixture',
			array(
				'methods'             => 'POST',
				'permission_callback' => function () {
					return current_user_can( 'manage_options' );
				},
				'callback'            => function ( WP_REST_Request $request ) {
					global $wpdb;

					$slug     = 'e2e-' . strtolower( wp_generate_password( 12, false ) );
					$event_id = wp_insert_post(
						array(
							'post_type'   => 'etn',
							'post_title'  => 'Fixture ' . $slug,
							'post_name'   => $slug,
							'post_status' => $request['status'] ?? 'publish',
						)
					);

					if ( isset( $request['raw_pin'] ) ) {
						$wpdb->insert(
							$wpdb->postmeta,
							array(
								'post_id'    => $event_id,
								'meta_key'   => '_soli_scanner_pin',
								'meta_value' => $request['raw_pin'],
							)
						);
						wp_cache_delete( $event_id, 'post_meta' );
					} elseif ( isset( $request['pin'] ) ) {
						update_post_meta( $event_id, '_soli_scanner_pin', $request['pin'] );
					}

					$attendees = array();
					foreach ( (array) ( $request['attendees'] ?? array() ) as $meta ) {
						$attendee_id = wp_insert_post(
							array(
								'post_type'   => 'etn-attendee',
								'post_title'  => 'Fixture attendee',
								'post_status' => 'publish',
							)
						);
						update_post_meta( $attendee_id, 'etn_event_id', $event_id );
						foreach ( $meta as $key => $value ) {
							update_post_meta( $attendee_id, $key, $value );
						}
						$attendees[] = $attendee_id;
					}

					return array(
						'event_id'  => $event_id,
						'slug'      => $slug,
						'attendees' => $attendees,
					);
				},
			)
		);
	}
);
