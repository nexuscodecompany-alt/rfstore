import { Outlet, useLocation } from 'react-router-dom';
import { Navbar } from '../components/shared/Navbar';
import { Footer } from '../components/shared/Footer';
import { Newsletter } from '../components/home/Newsletter';
import { Sheet } from '../components/shared/Sheet';
import { useGlobalStore } from '../store/global.store';
import { NavbarMobile } from '../components/shared/NavbarMobile';
import { ScrollToTop } from '../components/shared/ScrollToTop';
import { FloatingCart } from '../components/shared/FloatingCart';
import { CookieBanner } from '../components/shared/CookieBanner';
import { useCartTracking } from '../hooks/useCartTracking';
import { ChristmasSnow } from '../components/shared/ChristmasDecor';
import { SignupPromoPopup } from '../components/shared/SignupPromoPopup';
import { useRouteSeo } from '../lib/seo';

export const RootLayout = () => {
	const { pathname } = useLocation();
	useCartTracking();
	useRouteSeo();

	const isSheetOpen = useGlobalStore(state => state.isSheetOpen);
	const activeNavMobile = useGlobalStore(
		state => state.activeNavMobile
	);

	return (
		<div className='min-h-screen flex flex-col font-montserrat bg-white text-ink-900'>
			<ScrollToTop />
			<Navbar />

			<main className='container my-8 flex-1'>
				<Outlet />
			</main>

			{pathname === '/' && <Newsletter />}

			{isSheetOpen && <Sheet />}

			{activeNavMobile && <NavbarMobile />}

			<Footer />

			<FloatingCart />
			<CookieBanner />
			{/* "Registrate y tenés X% en tu primera compra" (se configura en /dashboard/cupones). */}
			<SignupPromoPopup />

			{/* Modo Navidad (se prende/apaga en /dashboard/home). Apagado no renderiza nada. */}
			<ChristmasSnow />
		</div>
	);
};
