import argon2 from 'argon2';

// argon2id resists both GPU cracking and side-channel attacks
const ARGON_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65536, 
  timeCost: 3,       
  parallelism: 1,
};

export const hashPassword = async (plainPassword) => {
  return argon2.hash(plainPassword, ARGON_OPTIONS);
};

export const verifyPassword = async (hashedPassword, plainPassword) => {
  return argon2.verify(hashedPassword, plainPassword);
};