<?php

namespace App\Support;

use BaconQrCode\Common\ErrorCorrectionLevel;
use BaconQrCode\Encoder\Encoder;
use BaconQrCode\Renderer\Color\Rgb;
use BaconQrCode\Renderer\Image\SvgImageBackEnd;
use BaconQrCode\Renderer\ImageRenderer;
use BaconQrCode\Renderer\RendererStyle\Fill;
use BaconQrCode\Renderer\RendererStyle\RendererStyle;
use BaconQrCode\Writer;

/**
 * QR image rendering directly on bacon/bacon-qr-code.
 *
 * Replaces simplesoftwareio/simple-qrcode (abandoned; its suggested
 * fork requires PHP >= 8.5 while the app supports ^8.2). That package
 * was only a fluent wrapper around Bacon anyway. Indigo on white,
 * 300px, 1-module margin, as before.
 */
class QrImage
{
    public static function svg(string $content): string
    {
        $renderer = new ImageRenderer(
            new RendererStyle(300, 1, null, null, Fill::uniformColor(
                new Rgb(255, 255, 255),
                new Rgb(79, 70, 229)
            )),
            new SvgImageBackEnd
        );

        return (new Writer($renderer))->writeString($content);
    }

    public static function png(string $content): string
    {
        // Bacon's PNG backend needs Imagick, which production does
        // not guarantee; GD is in the Dockerfile. Draw the encoded
        // matrix directly.
        $matrix = Encoder::encode($content, ErrorCorrectionLevel::L())->getMatrix();
        $modules = $matrix->getWidth();
        $margin = 1;
        $size = 300;
        $scale = max(1, intdiv($size, $modules + 2 * $margin));
        $canvas = $scale * ($modules + 2 * $margin);

        $image = imagecreatetruecolor($canvas, $canvas);
        $white = imagecolorallocate($image, 255, 255, 255);
        $indigo = imagecolorallocate($image, 79, 70, 229);
        imagefill($image, 0, 0, $white);

        for ($y = 0; $y < $modules; $y++) {
            for ($x = 0; $x < $modules; $x++) {
                if ($matrix->get($x, $y) === 1) {
                    imagefilledrectangle(
                        $image,
                        ($x + $margin) * $scale,
                        ($y + $margin) * $scale,
                        ($x + $margin + 1) * $scale - 1,
                        ($y + $margin + 1) * $scale - 1,
                        $indigo
                    );
                }
            }
        }

        ob_start();
        imagepng($image);
        $png = (string) ob_get_clean();
        imagedestroy($image);

        return $png;
    }
}
