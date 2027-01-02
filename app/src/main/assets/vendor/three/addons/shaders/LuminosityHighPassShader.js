import {
	Color
} from 'three';

/**
 * Luminosity
 * http://en.wikipedia.org/wiki/Luminosity
 */

const LuminosityHighPassShader = {

	name: 'LuminosityHighPassShader',

	shaderID: 'luminosityHighPass',

	uniforms: {

		'tDiffuse': { value: null },
		'luminosityThreshold': { value: 1.0 },
		'smoothWidth': { value: 1.0 },
		'defaultColor': { value: new Color( 0x000000 ) },
		'defaultOpacity': { value: 0.0 }

	},

	vertexShader: /* glsl */`

		varying vec2 vUv;

		void main() {

			vUv = uv;

			gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );

		}`,

	fragmentShader: /* glsl */`

		uniform sampler2D tDiffuse;
		uniform vec3 defaultColor;
		uniform float defaultOpacity;
		uniform float luminosityThreshold;
		uniform float smoothWidth;

		varying vec2 vUv;

		float safeHdrChannel( float v ) {
			#if __VERSION__ >= 300
				if ( isnan( v ) || isinf( v ) ) return 0.0;
			#else
				if ( !( v >= 0.0 && v <= 65000.0 ) ) return 0.0;
			#endif
			return clamp( v, 0.0, 32.0 );
		}

		vec3 safeHdrColor( vec3 c ) {
			return vec3( safeHdrChannel( c.r ), safeHdrChannel( c.g ), safeHdrChannel( c.b ) );
		}

		void main() {

			vec4 texel = texture2D( tDiffuse, vUv );
			texel.rgb = safeHdrColor( texel.rgb );
			texel.a = ( texel.a >= 0.0 && texel.a <= 1.0 ) ? texel.a : 1.0;

			float v = luminance( texel.xyz );

			vec4 outputColor = vec4( defaultColor.rgb, defaultOpacity );

			float alpha = smoothstep( luminosityThreshold, luminosityThreshold + smoothWidth, v );

			gl_FragColor = mix( outputColor, texel, alpha );

		}`

};

export { LuminosityHighPassShader };
