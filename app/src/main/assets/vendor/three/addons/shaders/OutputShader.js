const OutputShader = {

	name: 'OutputShader',

	uniforms: {

		'tDiffuse': { value: null },
		'toneMappingExposure': { value: 1 }

	},

	vertexShader: /* glsl */`
		precision highp float;

		uniform mat4 modelViewMatrix;
		uniform mat4 projectionMatrix;

		attribute vec3 position;
		attribute vec2 uv;

		varying vec2 vUv;

		void main() {

			vUv = uv;
			gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );

		}`,

	fragmentShader: /* glsl */`
	
		precision highp float;

		uniform sampler2D tDiffuse;

		#include <tonemapping_pars_fragment>
		#include <colorspace_pars_fragment>

		varying vec2 vUv;

		float safeOutChannel( float v ) {
			#if __VERSION__ >= 300
				if ( isnan( v ) || isinf( v ) ) return 0.0;
			#else
				if ( !( v >= 0.0 && v <= 65000.0 ) ) return 0.0;
			#endif
			return v;
		}

		vec3 safeOutColor( vec3 c ) {
			return vec3( safeOutChannel( c.r ), safeOutChannel( c.g ), safeOutChannel( c.b ) );
		}

		void main() {

			gl_FragColor = texture2D( tDiffuse, vUv );
			gl_FragColor.rgb = clamp( safeOutColor( gl_FragColor.rgb ), 0.0, 64.0 );
			gl_FragColor.a = ( gl_FragColor.a >= 0.0 && gl_FragColor.a <= 1.0 ) ? gl_FragColor.a : 1.0;

			// tone mapping

			#ifdef LINEAR_TONE_MAPPING

				gl_FragColor.rgb = LinearToneMapping( gl_FragColor.rgb );

			#elif defined( REINHARD_TONE_MAPPING )

				gl_FragColor.rgb = ReinhardToneMapping( gl_FragColor.rgb );

			#elif defined( CINEON_TONE_MAPPING )

				gl_FragColor.rgb = CineonToneMapping( gl_FragColor.rgb );

			#elif defined( ACES_FILMIC_TONE_MAPPING )

				gl_FragColor.rgb = ACESFilmicToneMapping( gl_FragColor.rgb );

			#elif defined( AGX_TONE_MAPPING )

				gl_FragColor.rgb = AgXToneMapping( gl_FragColor.rgb );

			#elif defined( NEUTRAL_TONE_MAPPING )

				gl_FragColor.rgb = NeutralToneMapping( gl_FragColor.rgb );

			#endif

			// color space

			#ifdef SRGB_TRANSFER

				gl_FragColor = sRGBTransferOETF( gl_FragColor );

			#endif

			gl_FragColor.rgb = clamp( safeOutColor( gl_FragColor.rgb ), 0.0, 1.0 );
			gl_FragColor.a = ( gl_FragColor.a >= 0.0 && gl_FragColor.a <= 1.0 ) ? gl_FragColor.a : 1.0;

		}`

};

export { OutputShader };
