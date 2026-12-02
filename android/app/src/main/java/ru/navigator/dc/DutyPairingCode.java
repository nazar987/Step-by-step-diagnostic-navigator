package ru.navigator.dc;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.Arrays;

final class DutyPairingCode {
    private static final String ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    private static final byte[] DOMAIN = "dc-duty-invite-v2:".getBytes(StandardCharsets.US_ASCII);
    private static final int SEED_LENGTH = 24;
    private static final int CODE_LENGTH = SEED_LENGTH + 1;
    private static final int KEY_LENGTH = 32;
    private static final SecureRandom RANDOM = new SecureRandom();

    private DutyPairingCode() {}

    static byte[] newKey() {
        byte[] seed = new byte[SEED_LENGTH];
        RANDOM.nextBytes(seed);
        for (int i = 0; i < seed.length; i++) {
            seed[i] = (byte) ALPHABET.charAt(seed[i] & 31);
        }
        return keyForSeed(seed);
    }

    static byte[] decode(String invite) {
        if (invite.length() > 128) return null;
        byte[] symbols = new byte[CODE_LENGTH];
        int length = 0;
        for (int i = 0; i < invite.length(); i++) {
            char symbol = invite.charAt(i);
            if (symbol == '-' || symbol == ' ' || (symbol >= '\t' && symbol <= '\r')) continue;
            symbol = normalize(symbol);
            if (length == CODE_LENGTH || ALPHABET.indexOf(symbol) < 0) return null;
            symbols[length++] = (byte) symbol;
        }
        if (length != CODE_LENGTH) return null;
        byte[] key = keyForSeed(Arrays.copyOf(symbols, SEED_LENGTH));
        return symbols[SEED_LENGTH] == checkSymbol(key) ? key : null;
    }

    static String format(byte[] key) {
        if (key.length != KEY_LENGTH) return null;
        byte[] seed = Arrays.copyOf(key, SEED_LENGTH);
        for (byte symbol : seed) {
            if (ALPHABET.indexOf(symbol) < 0) return null;
        }
        if (!MessageDigest.isEqual(key, keyForSeed(seed))) return null;

        StringBuilder invite = new StringBuilder(CODE_LENGTH + 4);
        for (int i = 0; i < CODE_LENGTH; i++) {
            if (i > 0 && i % 5 == 0) invite.append('-');
            invite.append(i == SEED_LENGTH ? checkSymbol(key) : (char) seed[i]);
        }
        return invite.toString();
    }

    private static char normalize(char symbol) {
        if (symbol >= 'a' && symbol <= 'z') symbol -= 'a' - 'A';
        return switch (symbol) {
            case 'O' -> '0';
            case 'I', 'L' -> '1';
            default -> symbol;
        };
    }

    private static byte[] keyForSeed(byte[] seed) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            digest.update(DOMAIN);
            byte[] hash = digest.digest(seed);
            // The suffix identifies compact keys when reopening an invitation from storage.
            byte[] key = Arrays.copyOf(seed, KEY_LENGTH);
            System.arraycopy(hash, 0, key, SEED_LENGTH, KEY_LENGTH - SEED_LENGTH);
            return key;
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException(error);
        }
    }

    private static char checkSymbol(byte[] key) {
        return ALPHABET.charAt(key[SEED_LENGTH] & 31);
    }
}
