<?php

namespace Soli\TicketScanner;

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

class Rest_API {

	private const NAMESPACE = 'soli_ticket_scanner/v1';

	private Validator    $validator;
	private Rate_Limiter $rate_limiter;

	public function __construct() {
		$this->validator    = new Validator();
		$this->rate_limiter = new Rate_Limiter();
	}

	public function init(): void {
		add_action( 'rest_api_init', array( $this, 'register_routes' ) );
	}

	public function register_routes(): void {
		register_rest_route(
			self::NAMESPACE,
			'/event-info/(?P<event_id>\d+)',
			array(
				'methods'             => 'GET',
				'callback'            => array( $this, 'get_event_info' ),
				'permission_callback' => '__return_true',
				// No validate_callback here: an unknown event in the route path is a
				// missing resource (404 from the callback), not a malformed request.
				'args'                => array(
					'event_id' => array(
						'required'          => true,
						'sanitize_callback' => 'absint',
					),
				),
			)
		);

		register_rest_route(
			self::NAMESPACE,
			'/verify-pin',
			array(
				'methods'             => 'POST',
				'callback'            => array( $this, 'verify_pin' ),
				'permission_callback' => '__return_true',
				'args'                => array(
					'event_id' => $this->get_event_id_arg(),
					'pin'      => array(
						'required' => true,
						'type'     => 'string',
					),
				),
			)
		);

		register_rest_route(
			self::NAMESPACE,
			'/lookup',
			array(
				'methods'             => 'POST',
				'callback'            => array( $this, 'lookup_ticket' ),
				'permission_callback' => '__return_true',
				'args'                => $this->get_ticket_args(),
			)
		);

		register_rest_route(
			self::NAMESPACE,
			'/checkin',
			array(
				'methods'             => 'POST',
				'callback'            => array( $this, 'checkin_ticket' ),
				'permission_callback' => '__return_true',
				'args'                => $this->get_ticket_args(),
			)
		);

		register_rest_route(
			self::NAMESPACE,
			'/events/(?P<event_id>\d+)/pin',
			array(
				array(
					'methods'             => 'GET',
					'callback'            => array( $this, 'get_admin_pin' ),
					'permission_callback' => array( $this, 'can_edit_event' ),
				),
				array(
					'methods'             => 'POST',
					'callback'            => array( $this, 'update_admin_pin' ),
					'permission_callback' => array( $this, 'can_edit_event' ),
					'args'                => array(
						'pin' => array(
							'required'          => true,
							'type'              => 'string',
							'validate_callback' => static function ( $value ) {
								return '' === $value || Access::is_valid_pin( $value );
							},
						),
					),
				),
			)
		);
	}

	private function get_event_id_arg(): array {
		return array(
			'required'          => true,
			'validate_callback' => array( $this, 'validate_event_id' ),
			'sanitize_callback' => 'absint',
		);
	}

	/**
	 * Shared argument definitions for ticket endpoints.
	 */
	private function get_ticket_args(): array {
		return array(
			'event_id'    => $this->get_event_id_arg(),
			'attendee_id' => array(
				'required'          => true,
				'sanitize_callback' => 'absint',
			),
			'ticket_id'   => array(
				'required' => true,
				'type'     => 'string',
			),
			// Not required here: a missing token is answered with 401 by check_token().
			'token'       => array(
				'type' => 'string',
			),
		);
	}

	/**
	 * Validate that an event ID corresponds to a published etn post.
	 */
	public function validate_event_id( $value ): bool {
		return is_scalar( $value ) && null !== Access::get_event( absint( $value ) );
	}

	public function can_edit_event( \WP_REST_Request $request ): bool {
		$event = get_post( absint( $request->get_param( 'event_id' ) ) );

		return $event && 'etn' === $event->post_type && current_user_can( 'edit_post', $event->ID );
	}

	/**
	 * Returns an error response unless the request carries a valid session token.
	 */
	private function check_token( \WP_REST_Request $request ): ?\WP_REST_Response {
		$event_id = $request->get_param( 'event_id' );

		if ( '' === Access::get_pin( $event_id ) ) {
			return $this->scanner_disabled_response();
		}

		$state = Access::check_token( $event_id, $request->get_param( 'token' ) );

		if ( Access::TOKEN_VALID === $state ) {
			return null;
		}

		// An expired token was genuine once, so it is not counted as a guess.
		if ( Access::TOKEN_INVALID === $state ) {
			$this->rate_limiter->record_failure( $event_id );
		}

		return new \WP_REST_Response(
			array(
				'status'   => 'error',
				'message'  => __( 'Session expired. Enter the PIN again.', 'soli-ticket-scanner' ),
				'attendee' => null,
			),
			401
		);
	}

	private function scanner_disabled_response(): \WP_REST_Response {
		return new \WP_REST_Response(
			array(
				'valid'    => false,
				'status'   => 'error',
				'message'  => __( 'The scanner is not enabled for this event.', 'soli-ticket-scanner' ),
				'attendee' => null,
			),
			403
		);
	}

	/**
	 * GET /event-info/{event_id}
	 *
	 * @return \WP_REST_Response|\WP_Error Event data, or a 404 error when the event does not exist.
	 */
	public function get_event_info( \WP_REST_Request $request ) {
		$event_id = $request->get_param( 'event_id' );
		$event    = Access::get_event( $event_id );

		if ( ! $event ) {
			return new \WP_Error(
				'soli_ticket_scanner_event_not_found',
				__( 'Event not found.', 'soli-ticket-scanner' ),
				array( 'status' => 404 )
			);
		}

		return new \WP_REST_Response(
			array(
				'event_id'        => $event_id,
				'event_title'     => $event->post_title,
				'event_date'      => get_post_meta( $event_id, 'etn_start_date', true ),
				'scanner_enabled' => '' !== Access::get_pin( $event_id ),
			),
			200
		);
	}

	/**
	 * POST /verify-pin
	 */
	public function verify_pin( \WP_REST_Request $request ): \WP_REST_Response {
		$event_id = $request->get_param( 'event_id' );

		if ( '' === Access::get_pin( $event_id ) ) {
			return $this->scanner_disabled_response();
		}

		if ( ! $this->rate_limiter->claim_attempt( $event_id ) ) {
			return new \WP_REST_Response(
				array(
					'valid'   => false,
					'message' => __( 'Too many attempts. Please try again later.', 'soli-ticket-scanner' ),
				),
				429
			);
		}

		if ( ! Access::pin_matches( $event_id, $request->get_param( 'pin' ) ) ) {
			return new \WP_REST_Response(
				array(
					'valid'   => false,
					'message' => __( 'Incorrect PIN.', 'soli-ticket-scanner' ),
				),
				403
			);
		}

		$this->rate_limiter->release( $event_id );

		$response = new \WP_REST_Response(
			array(
				'valid'      => true,
				'message'    => __( 'PIN verified.', 'soli-ticket-scanner' ),
				'token'      => Access::issue_token( $event_id ),
				'expires_in' => Access::TOKEN_LIFETIME,
			),
			200
		);
		$response->header( 'Cache-Control', 'no-store' );

		return $response;
	}

	/**
	 * POST /lookup — Read-only ticket info, no check-in.
	 */
	public function lookup_ticket( \WP_REST_Request $request ): \WP_REST_Response {
		return $this->ticket_response( $request, 'lookup_ticket' );
	}

	/**
	 * POST /checkin — Actually check in the ticket.
	 */
	public function checkin_ticket( \WP_REST_Request $request ): \WP_REST_Response {
		return $this->ticket_response( $request, 'checkin_ticket' );
	}

	private function ticket_response( \WP_REST_Request $request, string $method ): \WP_REST_Response {
		$token_error = $this->check_token( $request );
		if ( $token_error ) {
			return $token_error;
		}

		$result = $this->validator->$method(
			$request->get_param( 'attendee_id' ),
			$request->get_param( 'ticket_id' ),
			$request->get_param( 'event_id' )
		);

		return new \WP_REST_Response( $result, 'error' === $result['status'] ? 400 : 200 );
	}

	/**
	 * GET /events/{event_id}/pin — for the event editor, requires edit_post.
	 */
	public function get_admin_pin( \WP_REST_Request $request ): \WP_REST_Response {
		$event_id = absint( $request->get_param( 'event_id' ) );

		return new \WP_REST_Response(
			array(
				'pin'         => Access::get_pin( $event_id ),
				'scanner_url' => home_url( '/scanner/' . get_post_field( 'post_name', $event_id ) . '/' ),
			),
			200
		);
	}

	/**
	 * POST /events/{event_id}/pin — an empty PIN switches the scanner off.
	 */
	public function update_admin_pin( \WP_REST_Request $request ): \WP_REST_Response {
		$event_id = absint( $request->get_param( 'event_id' ) );
		$pin      = $request->get_param( 'pin' );

		if ( '' === $pin ) {
			delete_post_meta( $event_id, Access::PIN_META );
		} else {
			update_post_meta( $event_id, Access::PIN_META, $pin );
		}

		return $this->get_admin_pin( $request );
	}
}
