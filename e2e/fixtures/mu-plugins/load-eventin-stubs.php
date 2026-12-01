<?php
/**
 * Plugin Name: Load Eventin stubs (e2e fixture)
 * Description: The tests environment maps this folder over wp-content/mu-plugins, so it loads the Eventin stubs from e2e/mu-plugins itself.
 */

foreach ( glob( WP_CONTENT_DIR . '/soli-e2e/mu-plugins/*.php' ) as $soli_e2e_stub ) {
	require_once $soli_e2e_stub;
}
