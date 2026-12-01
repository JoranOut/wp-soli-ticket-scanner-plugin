<?php

namespace Soli\TicketScanner;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

class Admin_Fields {

	public function init(): void {
		add_action( 'init', array( $this, 'register_meta' ) );
		add_action( 'admin_enqueue_scripts', array( $this, 'enqueue_admin_scripts' ) );
	}

	/**
	 * Register the PIN meta. It stays out of core REST, which applies no
	 * permission check when reading meta; the editor uses /events/{id}/pin.
	 */
	public function register_meta(): void {
		register_post_meta(
			'etn',
			Access::PIN_META,
			array(
				'show_in_rest'      => false,
				'single'            => true,
				'type'              => 'string',
				'sanitize_callback' => array( Access::class, 'sanitize_pin' ),
				'auth_callback'     => static function ( $allowed, $meta_key, $post_id ) {
					return current_user_can( 'edit_post', $post_id );
				},
			)
		);
	}

	/**
	 * Enqueue admin JS only on the Eventin admin page.
	 */
	public function enqueue_admin_scripts( string $hook ): void {
		// Eventin's admin SPA runs on admin.php?page=eventin
		if ( 'admin_page_eventin' !== $hook && 'toplevel_page_eventin' !== $hook ) {
			return;
		}

		wp_enqueue_script(
			'soli-admin-scanner-fields',
			SOLI_TICKET_SCANNER__PLUGIN_DIR_URL . 'assets/js/admin-scanner-fields.js',
			array(),
			SOLI_TICKET_SCANNER__PLUGIN_VERSION,
			true
		);

		wp_localize_script(
			'soli-admin-scanner-fields',
			'soliScannerAdmin',
			array(
				'restUrl' => rest_url( 'soli_ticket_scanner/v1/events/' ),
				'nonce'   => wp_create_nonce( 'wp_rest' ),
			)
		);
	}
}
