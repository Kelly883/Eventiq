/**
 * Single QR implementation lives in checkout (shared by ticket detail,
 * confirmation and delivery pages); re-exported here for the delivery
 * barrel instead of duplicating it.
 */
import QRCodeDisplay from '../../checkout/components/QRCodeDisplay';
export { QRCodeDisplay };
export default QRCodeDisplay;
