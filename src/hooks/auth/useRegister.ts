import { useMutation, useQueryClient } from '@tanstack/react-query';
import { signUp } from '../../actions';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { claimSignupCoupon, WELCOME_COUPON_STORAGE } from '../../actions/signupPromo';

// redirectTo: a dónde volver después de registrarse (ej. el checkout).
export const useRegister = (redirectTo = '/') => {
	const navigate = useNavigate();
	const queryClient = useQueryClient();

	const { mutate, isPending } = useMutation({
		mutationFn: signUp,
		onSuccess: async () => {
			queryClient.invalidateQueries({ queryKey: ['user'] });
			// Promo de registro: si está prendida, el servidor emite el cupón
			// personal y se lo mostramos (popup en la tienda / sugerencia en el
			// checkout). Si está apagada o falla, el registro sigue igual.
			const coupon = await claimSignupCoupon();
			if (coupon) {
				try {
					localStorage.setItem(WELCOME_COUPON_STORAGE, JSON.stringify(coupon));
				} catch {
					/* sin storage: lo ve igual en el checkout */
				}
				queryClient.invalidateQueries({ queryKey: ['welcome-coupon'] });
			}
			navigate(redirectTo);
		},
		onError: err => {
			toast.error(err.message, {
				position: 'bottom-right',
			});
		},
	});

	return {
		mutate,
		isPending,
	};
};
